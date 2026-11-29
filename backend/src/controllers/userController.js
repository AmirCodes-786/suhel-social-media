import User from '../models/User.js';
import Profile from '../models/Profile.js';
import Follow from '../models/Follow.js';
import { populateUserCounts, populateBatchUserCounts, formatUser } from '../utils/formatters.js';
import { createNotification, deleteNotification } from '../services/notificationService.js';
import { uploadMediaWithMeta, sanitizeMediaUrl } from '../services/storageService.js';
import { enqueueMediaCleanup } from '../services/mediaCleanupService.js';

export const getCurrentUser = async (req, res, next) => {
  try {
    const user = await populateUserCounts(req.user, req.userId);
    return res.json(user);
  } catch (error) {
    next(error);
  }
};

export const updateCurrentUser = async (req, res, next) => {
  try {
    const user = req.user;
    const { username, first_name, last_name, bio, website, location } = req.body;

    // Check username conflict if changing
    if (username && username.trim().toLowerCase() !== user.username) {
      const cleanUsername = username.trim().toLowerCase();
      const existing = await User.findOne({ username: cleanUsername, _id: { $ne: user._id } });
      if (existing) {
        return res.status(400).json({ error: 'Username already taken' });
      }
      user.username = cleanUsername;
    }

    if (first_name !== undefined) user.first_name = first_name;
    if (last_name !== undefined) user.last_name = last_name;
    await user.save();

    // Update Profile
    let profile = await Profile.findOne({ user: user._id });
    if (!profile) {
      profile = new Profile({ user: user._id });
    }

    if (bio !== undefined) profile.bio = bio;
    if (website !== undefined) profile.website = website;
    if (location !== undefined) profile.location = location;

    let hasUploadedAvatar = false;
    let hasUploadedCover = false;
    const oldAvatarUrl = profile.profile_picture;
    const oldAvatarMeta = profile.profile_picture_meta;
    const oldCoverUrl = profile.cover_picture;
    const oldCoverMeta = profile.cover_picture_meta;

    // Handle files if uploaded via multer (e.g. profile_picture, cover_picture)
    if (req.files) {
      if (req.files.profile_picture && req.files.profile_picture[0]) {
        const uploaded = await uploadMediaWithMeta(req.files.profile_picture[0], 'profiles/pictures');
        profile.profile_picture = uploaded.url;
        profile.profile_picture_meta = uploaded.meta || undefined;
        hasUploadedAvatar = true;
      }
      if (req.files.cover_picture && req.files.cover_picture[0]) {
        const uploaded = await uploadMediaWithMeta(req.files.cover_picture[0], 'profiles/covers');
        profile.cover_picture = uploaded.url;
        profile.cover_picture_meta = uploaded.meta || undefined;
        hasUploadedCover = true;
      }
    } else if (req.file) {
      // Single file upload
      if (req.body.type === 'cover' || req.file.fieldname === 'cover_picture') {
        const uploaded = await uploadMediaWithMeta(req.file, 'profiles/covers');
        profile.cover_picture = uploaded.url;
        profile.cover_picture_meta = uploaded.meta || undefined;
        hasUploadedCover = true;
      } else {
        const uploaded = await uploadMediaWithMeta(req.file, 'profiles/pictures');
        profile.profile_picture = uploaded.url;
        profile.profile_picture_meta = uploaded.meta || undefined;
        hasUploadedAvatar = true;
      }
    }

    // Direct string URL updates if supplied in JSON and no new file was uploaded
    if (!hasUploadedAvatar && req.body.profile_picture) {
      const safeAvatar = sanitizeMediaUrl(req.body.profile_picture);
      if (safeAvatar) profile.profile_picture = safeAvatar;
    }
    if (!hasUploadedCover && req.body.cover_picture) {
      const safeCover = sanitizeMediaUrl(req.body.cover_picture);
      if (safeCover) profile.cover_picture = safeCover;
    }

    await profile.save();

    // Clean up replaced old profile images asynchronously after successful save
    if (hasUploadedAvatar && oldAvatarUrl && oldAvatarUrl !== profile.profile_picture) {
      void enqueueMediaCleanup({
        mediaUrl: oldAvatarUrl,
        meta: oldAvatarMeta,
        sourceType: 'profile_avatar',
        sourceId: profile._id,
        ownerId: req.userId,
      }).catch(() => {});
    }
    if (hasUploadedCover && oldCoverUrl && oldCoverUrl !== profile.cover_picture) {
      void enqueueMediaCleanup({
        mediaUrl: oldCoverUrl,
        meta: oldCoverMeta,
        sourceType: 'profile_cover',
        sourceId: profile._id,
        ownerId: req.userId,
      }).catch(() => {});
    }

    user.profile = profile;

    const formattedUser = await populateUserCounts(user, req.userId);
    return res.json(formattedUser);
  } catch (error) {
    next(error);
  }
};

export const getUserProfile = async (req, res, next) => {
  try {
    const { username } = req.params;
    if (!username || username === 'undefined' || username === 'null') {
      return res.status(404).json({ detail: 'Not found.' });
    }

    let user = await User.findOne({ username: username.toLowerCase() }).populate('profile');
    if (!user) {
      user = await User.findById(username).populate('profile').catch(() => null);
    }

    if (!user) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    const formattedUser = await populateUserCounts(user, req.userId);
    return res.json(formattedUser);
  } catch (error) {
    next(error);
  }
};

export const followUser = async (req, res, next) => {
  try {
    const { username } = req.params;
    // Support both username and UUID id lookups
    let targetUser = await User.findOne({ username: username.toLowerCase() });
    if (!targetUser) {
      // Try by _id (UUID)
      targetUser = await User.findById(username).catch(() => null);
    }

    if (!targetUser) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    const currentUserId = req.userId;
    const targetUserId = targetUser._id.toString();

    if (currentUserId === targetUserId) {
      return res.status(400).json({ error: 'You cannot follow yourself' });
    }

    const existingFollow = await Follow.findOne({
      follower: currentUserId,
      following: targetUserId,
    });

    if (existingFollow) {
      await Follow.deleteOne({ _id: existingFollow._id });

      // Non-blocking notification cleanup
      void deleteNotification({
        recipient: targetUserId,
        sender: currentUserId,
        type: 'follow',
      }).catch(() => {});

      return res.json({
        is_following: false,
        message: `Unfollowed ${username}`,
      });
    }

    try {
      await Follow.create({
        follower: currentUserId,
        following: targetUserId,
      });
    } catch (followErr) {
      if (followErr?.code === 11000) {
        return res.json({
          is_following: true,
          message: `Followed ${username}`,
        });
      }
      throw followErr;
    }

    // Non-blocking notification
    void createNotification({
      recipient: targetUserId,
      sender: currentUserId,
      type: 'follow',
    }).catch(() => {});

    return res.json({
      is_following: true,
      message: `Followed ${username}`,
    });
  } catch (error) {
    next(error);
  }
};

export const getFollowers = async (req, res, next) => {
  try {
    const { username } = req.params;
    const user = await User.findOne({ username: username.toLowerCase() });

    if (!user) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const skip = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    const follows = await Follow.find({ following: user._id })
      .skip(skip)
      .limit(limit)
      .populate({
        path: 'follower',
        populate: { path: 'profile' },
      });

    const rawFollowers = follows.map((f) => f.follower).filter(Boolean);
    const followerUsers = await populateBatchUserCounts(rawFollowers, req.userId);

    return res.json(followerUsers);
  } catch (error) {
    next(error);
  }
};

export const getFollowing = async (req, res, next) => {
  try {
    const { username } = req.params;
    const user = await User.findOne({ username: username.toLowerCase() });

    if (!user) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const skip = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    const follows = await Follow.find({ follower: user._id })
      .skip(skip)
      .limit(limit)
      .populate({
        path: 'following',
        populate: { path: 'profile' },
      });

    const rawFollowing = follows.map((f) => f.following).filter(Boolean);
    const followingUsers = await populateBatchUserCounts(rawFollowing, req.userId);

    return res.json(followingUsers);
  } catch (error) {
    next(error);
  }
};

export const searchUsers = async (req, res, next) => {
  try {
    const query = req.query.q ? req.query.q.trim() : '';
    if (!query) {
      return res.json([]);
    }

    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    const users = await User.find({
      $or: [{ username: regex }, { first_name: regex }, { last_name: regex }],
    })
      .limit(20)
      .populate('profile');

    const formattedUsers = await populateBatchUserCounts(users, req.userId);

    return res.json(formattedUsers);
  } catch (error) {
    next(error);
  }
};

export const getCreatorSuggestions = async (req, res, next) => {
  try {
    const currentUserId = req.userId;

    // Get list of followed user IDs
    const follows = await Follow.find({ follower: currentUserId }).select('following');
    const followedIds = follows.map((f) => f.following);

    // Exclude self and already followed users
    const excludedIds = [currentUserId, ...followedIds];

    const suggestions = await User.find({
      _id: { $nin: excludedIds },
    })
      .limit(5)
      .populate('profile');

    const formattedSuggestions = await populateBatchUserCounts(suggestions, currentUserId);

    return res.json(formattedSuggestions);
  } catch (error) {
    next(error);
  }
};

export default {
  getCurrentUser,
  updateCurrentUser,
  getUserProfile,
  followUser,
  getFollowers,
  getFollowing,
  searchUsers,
  getCreatorSuggestions,
};
