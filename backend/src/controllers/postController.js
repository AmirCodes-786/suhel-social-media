import Post from '../models/Post.js';
import Like from '../models/Like.js';
import Comment from '../models/Comment.js';
import SavedPost from '../models/SavedPost.js';
import Follow from '../models/Follow.js';
import User from '../models/User.js';
import { formatPost, formatComment } from '../utils/formatters.js';
import { resolveUserByIdentifier } from '../utils/userLookup.js';
import { createNotification, deleteNotification } from '../services/notificationService.js';
import { uploadMediaWithMeta, sanitizeMediaUrl } from '../services/storageService.js';
import { enqueueMediaCleanup } from '../services/mediaCleanupService.js';

// Helper to enrich posts with likes_count, comments_count, is_liked, is_saved
const enrichPosts = async (posts, currentUserId) => {
  if (!posts || posts.length === 0) return [];

  const postIds = posts.map((p) => p._id);

  const [userLikes, userSaves] = await Promise.all([
    currentUserId
      ? Like.find({ user: currentUserId, post: { $in: postIds } }).select('post').lean()
      : [],
    currentUserId
      ? SavedPost.find({ user: currentUserId, post: { $in: postIds } }).select('post').lean()
      : [],
  ]);

  const likedSet = new Set(userLikes.map((l) => l.post.toString()));
  const savedSet = new Set(userSaves.map((s) => s.post.toString()));

  return posts.map((post) => {
    const id = post._id.toString();
    return formatPost(post, currentUserId, {
      likes_count: post.likes_count || 0,
      comments_count: post.comments_count || 0,
      is_liked: likedSet.has(id),
      is_saved: savedSet.has(id),
    });
  });
};

// Compound cursor helper: supports "isoDate|objectId" or plain "isoDate"
const applyCompoundCursor = (query, cursor) => {
  if (!cursor || typeof cursor !== 'string') return;
  const [datePart, idPart] = cursor.split('|');
  const cursorDate = new Date(datePart);
  if (isNaN(cursorDate.getTime())) return;

  if (idPart) {
    query.$or = [
      { createdAt: { $lt: cursorDate } },
      { createdAt: cursorDate, _id: { $lt: idPart } },
    ];
  } else {
    query.createdAt = { $lt: cursorDate };
  }
};

const formatCompoundCursor = (post) => {
  if (!post || !post.createdAt) return null;
  return `${post.createdAt.toISOString()}|${post._id.toString()}`;
};

export const getPosts = async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const query = {};

    applyCompoundCursor(query, req.query.before || req.query.cursor);

    const posts = await Post.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate({ path: 'author', populate: { path: 'profile' } });

    const hasMore = posts.length > limit;
    const paginatedPosts = hasMore ? posts.slice(0, limit) : posts;
    const enriched = await enrichPosts(paginatedPosts, req.userId);

    const nextCursor = paginatedPosts.length > 0
      ? formatCompoundCursor(paginatedPosts[paginatedPosts.length - 1])
      : null;

    res.setHeader('X-Has-More', String(hasMore));
    if (nextCursor) {
      res.setHeader('X-Next-Cursor', nextCursor);
    }

    return res.json(enriched);
  } catch (error) {
    next(error);
  }
};

export const createPost = async (req, res, next) => {
  let uploadedUrl = null;
  let uploadedMeta = null;
  try {
    let { content, media_type, media } = req.body;
    media_type = media_type || 'text';

    if (req.file) {
      const uploaded = await uploadMediaWithMeta(req.file, 'posts/media');
      uploadedUrl = uploaded.url;
      uploadedMeta = uploaded.meta;
      media = uploaded.url;
      if (req.file.mimetype.startsWith('image/')) {
        media_type = 'image';
      } else if (req.file.mimetype.startsWith('video/')) {
        media_type = 'video';
      }
    } else if (media) {
      media = sanitizeMediaUrl(media);
    }

    const post = await Post.create({
      author: req.userId,
      content: content || '',
      media: media || null,
      media_meta: uploadedMeta || undefined,
      media_type,
    });

    await post.populate({ path: 'author', populate: { path: 'profile' } });
    const formatted = formatPost(post, req.userId, {
      likes_count: 0,
      comments_count: 0,
      is_liked: false,
      is_saved: false,
    });

    return res.status(201).json(formatted);
  } catch (error) {
    if (uploadedUrl) {
      void enqueueMediaCleanup({
        mediaUrl: uploadedUrl,
        meta: uploadedMeta,
        sourceType: 'orphan',
        ownerId: req.userId,
      }).catch(() => {});
    }
    next(error);
  }
};

export const getFollowingFeed = async (req, res, next) => {
  try {
    const currentUserId = req.userId;
    const follows = await Follow.find({ follower: currentUserId }).select('following');
    const followedIds = follows.map((f) => f.following);
    const authorIds = [...followedIds, currentUserId];

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 15, 1), 50);
    const query = { author: { $in: authorIds } };

    applyCompoundCursor(query, req.query.before || req.query.cursor);

    const posts = await Post.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate({ path: 'author', populate: { path: 'profile' } });

    const hasMore = posts.length > limit;
    const paginatedPosts = hasMore ? posts.slice(0, limit) : posts;
    const enriched = await enrichPosts(paginatedPosts, currentUserId);

    const nextCursor = paginatedPosts.length > 0
      ? formatCompoundCursor(paginatedPosts[paginatedPosts.length - 1])
      : null;

    res.setHeader('X-Has-More', String(hasMore));
    if (nextCursor) {
      res.setHeader('X-Next-Cursor', nextCursor);
    }

    return res.json(enriched);
  } catch (error) {
    next(error);
  }
};

export const getTrendingFeed = async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const rankedIds = await Post.aggregate([
      { $match: { createdAt: { $gte: sevenDaysAgo } } },
      {
        $addFields: {
          score: {
            $add: [{ $ifNull: ['$likes_count', 0] }, { $ifNull: ['$comments_count', 0] }],
          },
        },
      },
      { $sort: { score: -1, createdAt: -1 } },
      { $limit: limit },
      { $project: { _id: 1 } },
    ]);

    const idList = rankedIds.map((r) => r._id);
    if (idList.length === 0) {
      return res.json([]);
    }

    const posts = await Post.find({ _id: { $in: idList } })
      .populate({ path: 'author', populate: { path: 'profile' } });

    const orderMap = new Map(idList.map((id, idx) => [id.toString(), idx]));
    posts.sort((a, b) => (orderMap.get(a._id.toString()) ?? 0) - (orderMap.get(b._id.toString()) ?? 0));

    const enriched = await enrichPosts(posts, req.userId);
    return res.json(enriched);
  } catch (error) {
    next(error);
  }
};

export const getSavedPosts = async (req, res, next) => {
  try {
    const saved = await SavedPost.find({ user: req.userId }).select('post');
    const postIds = saved.map((s) => s.post);

    const posts = await Post.find({ _id: { $in: postIds } })
      .sort({ createdAt: -1 })
      .populate({ path: 'author', populate: { path: 'profile' } });

    const enriched = await enrichPosts(posts, req.userId);
    return res.json(enriched);
  } catch (error) {
    next(error);
  }
};

export const getUserPosts = async (req, res, next) => {
  try {
    const user = await resolveUserByIdentifier(req.params.username, {
      currentUserId: req.userId,
    });

    if (!user) {
      return res.status(404).json({ detail: 'User not found.' });
    }

    const posts = await Post.find({ author: user._id })
      .sort({ createdAt: -1 })
      .populate({ path: 'author', populate: { path: 'profile' } });

    const enriched = await enrichPosts(posts, req.userId);
    return res.json(enriched);
  } catch (error) {
    next(error);
  }
};

export const getPostDetail = async (req, res, next) => {
  try {
    const post = await Post.findById(req.params.id).populate({
      path: 'author',
      populate: { path: 'profile' },
    });

    if (!post) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    const enrichedList = await enrichPosts([post], req.userId);
    return res.json(enrichedList[0]);
  } catch (error) {
    next(error);
  }
};

export const updatePost = async (req, res, next) => {
  try {
    const post = await Post.findById(req.params.id);

    if (!post) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    if (post.author.toString() !== req.userId) {
      return res.status(403).json({ detail: 'You are not the author of this post.' });
    }

    if (req.body.content !== undefined) post.content = req.body.content;
    if (req.body.media !== undefined) post.media = req.body.media;
    if (req.body.media_type !== undefined) post.media_type = req.body.media_type;

    await post.save();
    await post.populate({ path: 'author', populate: { path: 'profile' } });

    const enrichedList = await enrichPosts([post], req.userId);
    return res.json(enrichedList[0]);
  } catch (error) {
    next(error);
  }
};

export const deletePost = async (req, res, next) => {
  try {
    const post = await Post.findById(req.params.id);

    if (!post) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    if (post.author.toString() !== req.userId) {
      return res.status(403).json({ detail: 'You are not the author of this post.' });
    }

    await Promise.all([
      Post.deleteOne({ _id: post._id }),
      Like.deleteMany({ post: post._id }),
      Comment.deleteMany({ post: post._id }),
      SavedPost.deleteMany({ post: post._id }),
    ]);

    if (post.media) {
      void enqueueMediaCleanup({
        mediaUrl: post.media,
        meta: post.media_meta,
        sourceType: 'post',
        sourceId: post._id,
        ownerId: post.author,
      }).catch(() => {});
    }

    return res.status(204).send();
  } catch (error) {
    next(error);
  }
};

export const likePost = async (req, res, next) => {
  try {
    const post = await Post.findById(req.params.pk || req.params.id);

    if (!post) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    const existingLike = await Like.findOne({
      user: req.userId,
      post: post._id,
    });

    if (existingLike) {
      await Like.deleteOne({ _id: existingLike._id });
      void deleteNotification({
        recipient: post.author,
        sender: req.userId,
        type: 'like',
        post: post._id,
      }).catch(() => {});

      const updatedPost = await Post.findByIdAndUpdate(post._id, { $inc: { likes_count: -1 } }, { new: true });
      return res.json({ is_liked: false, likes_count: Math.max(0, updatedPost.likes_count) });
    }

    try {
      await Like.create({
        user: req.userId,
        post: post._id,
      });
    } catch (likeErr) {
      if (likeErr?.code === 11000) {
        return res.json({ is_liked: true, likes_count: post.likes_count || 0 });
      }
      throw likeErr;
    }

    const updatedPost = await Post.findByIdAndUpdate(post._id, { $inc: { likes_count: 1 } }, { new: true });

    if (post.author.toString() !== req.userId) {
      void createNotification({
        recipient: post.author,
        sender: req.userId,
        type: 'like',
        post: post._id,
      }).catch(() => {});
    }

    return res.json({ is_liked: true, likes_count: updatedPost.likes_count });
  } catch (error) {
    next(error);
  }
};

export const savePost = async (req, res, next) => {
  try {
    const post = await Post.findById(req.params.pk || req.params.id);

    if (!post) {
      return res.status(404).json({ detail: 'Not found.' });
    }

    const existingSave = await SavedPost.findOne({
      user: req.userId,
      post: post._id,
    });

    if (existingSave) {
      await SavedPost.deleteOne({ _id: existingSave._id });
      return res.json({ is_saved: false });
    }

    try {
      await SavedPost.create({
        user: req.userId,
        post: post._id,
      });
    } catch (saveErr) {
      if (saveErr?.code === 11000) {
        return res.json({ is_saved: true });
      }
      throw saveErr;
    }

    return res.json({ is_saved: true });
  } catch (error) {
    next(error);
  }
};

export const getComments = async (req, res, next) => {
  try {
    const postId = req.params.post_id || req.params.postId;

    // Fetch root comments (parent is null)
    const rootComments = await Comment.find({ post: postId, parent: null })
      .sort({ createdAt: 1 })
      .populate({ path: 'author', populate: { path: 'profile' } });

    // Fetch replies for each root comment
    const commentIds = rootComments.map((c) => c._id);
    const replies = await Comment.find({ parent: { $in: commentIds } })
      .sort({ createdAt: 1 })
      .populate({ path: 'author', populate: { path: 'profile' } });

    const replyMap = new Map();
    for (const reply of replies) {
      const pId = reply.parent.toString();
      if (!replyMap.has(pId)) replyMap.set(pId, []);
      replyMap.get(pId).push(reply);
    }

    const formatted = rootComments.map((rc) => {
      const rcReplies = replyMap.get(rc._id.toString()) || [];
      return formatComment(rc, req.userId, rcReplies);
    });

    return res.json(formatted);
  } catch (error) {
    next(error);
  }
};

export const createComment = async (req, res, next) => {
  try {
    const postId = req.params.post_id || req.params.postId;
    const { content, parent } = req.body;

    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Content is required' });
    }

    const post = await Post.findById(postId);
    if (!post) {
      return res.status(404).json({ detail: 'Post not found.' });
    }

    let parentComment = null;
    if (parent) {
      parentComment = await Comment.findById(parent);
    }

    const comment = await Comment.create({
      post: post._id,
      author: req.userId,
      content: content.trim(),
      parent: parentComment ? parentComment._id : null,
    });
    
    await Post.updateOne({ _id: post._id }, { $inc: { comments_count: 1 } });

    await comment.populate({ path: 'author', populate: { path: 'profile' } });

    // Trigger non-blocking notification
    if (parentComment && parentComment.author.toString() !== req.userId) {
      void createNotification({
        recipient: parentComment.author,
        sender: req.userId,
        type: 'comment',
        post: post._id,
        comment: comment._id,
      }).catch(() => {});
    } else if (!parentComment && post.author.toString() !== req.userId) {
      void createNotification({
        recipient: post.author,
        sender: req.userId,
        type: 'comment',
        post: post._id,
        comment: comment._id,
      }).catch(() => {});
    }

    const formatted = formatComment(comment, req.userId, []);
    return res.status(201).json(formatted);
  } catch (error) {
    next(error);
  }
};

export const deleteComment = async (req, res, next) => {
  try {
    const postId = req.params.post_id || req.params.postId;
    const commentId = req.params.comment_id || req.params.commentId;

    const comment = await Comment.findOne({ _id: commentId, post: postId });
    if (!comment) {
      return res.status(404).json({ detail: 'Comment not found.' });
    }

    const post = await Post.findById(postId).select('author comments_count');
    const isCommentAuthor = comment.author.toString() === req.userId;
    const isPostAuthor = post && post.author.toString() === req.userId;

    if (!isCommentAuthor && !isPostAuthor) {
      return res.status(403).json({ detail: 'You are not authorized to delete this comment.' });
    }

    const deleteRes = await Comment.deleteMany({
      $or: [{ _id: comment._id }, { parent: comment._id }],
    });
    const deletedCount = deleteRes.deletedCount || 1;

    let nextCount = 0;
    if (post) {
      const updated = await Post.findByIdAndUpdate(
        post._id,
        { $inc: { comments_count: -deletedCount } },
        { new: true }
      );
      if (updated && updated.comments_count < 0) {
        updated.comments_count = 0;
        await Post.updateOne({ _id: post._id }, { $set: { comments_count: 0 } });
      }
      nextCount = Math.max(0, updated?.comments_count ?? 0);
    }

    return res.json({
      success: true,
      deleted_count: deletedCount,
      comments_count: nextCount,
    });
  } catch (error) {
    next(error);
  }
};

export default {
  getPosts,
  createPost,
  getFollowingFeed,
  getTrendingFeed,
  getSavedPosts,
  getUserPosts,
  getPostDetail,
  updatePost,
  deletePost,
  likePost,
  savePost,
  getComments,
  createComment,
  deleteComment,
};
