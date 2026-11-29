import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import Profile from '../models/Profile.js';
import config from '../config/index.js';
import { populateUserCounts } from '../utils/formatters.js';

const generateToken = (userId) => {
  return jwt.sign({ id: userId }, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn,
  });
};

export const register = async (req, res, next) => {
  try {
    const { email, username, password, first_name, last_name } = req.body;

    if (!email || !username || !password) {
      return res.status(400).json({
        error: 'Email, username, and password are required.',
      });
    }

    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        error: 'Password must be at least 6 characters.',
      });
    }

    const cleanUsername = username.trim().toLowerCase();
    const cleanEmail = email.trim().toLowerCase();

    // Check existing
    const existingUser = await User.findOne({
      $or: [{ email: cleanEmail }, { username: cleanUsername }],
    });

    if (existingUser) {
      if (existingUser.email === cleanEmail) {
        return res.status(400).json({ error: 'Email already registered.' });
      }
      return res.status(400).json({ error: 'Username already taken.' });
    }

    const user = await User.create({
      email: cleanEmail,
      username: cleanUsername,
      password,
      first_name: first_name || '',
      last_name: last_name || '',
    });

    const profile = await Profile.create({
      user: user._id,
    });
    user.profile = profile;

    const token = generateToken(user._id);
    const formattedUser = await populateUserCounts(user, user._id);

    return res.status(201).json({
      user: formattedUser,
      token,
      access_token: token,
    });
  } catch (error) {
    next(error);
  }
};

export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        error: 'Email and password are required.',
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: cleanEmail }).select('+password').populate('profile');

    if (!user) {
      return res.status(400).json({
        error: 'Invalid email or password.',
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(400).json({
        error: 'Invalid email or password.',
      });
    }

    const token = generateToken(user._id);
    const formattedUser = await populateUserCounts(user, user._id);

    return res.json({
      user: formattedUser,
      token,
      access_token: token,
    });
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req, res, next) => {
  try {
    const user = await populateUserCounts(req.user, req.userId);
    const token = generateToken(user._id || user.id);
    return res.json({
      ...user,
      token,
      access_token: token,
    });
  } catch (error) {
    next(error);
  }
};

export const changePassword = async (req, res, next) => {
  try {
    const { old_password, new_password } = req.body;
    if (!new_password) {
      return res.status(400).json({ error: 'New password is required.' });
    }

    const user = await User.findById(req.userId).select('+password');
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    if (user.password) {
      if (!old_password) {
        return res.status(400).json({ error: 'Current password is required.' });
      }
      const isMatch = await user.comparePassword(old_password);
      if (!isMatch) {
        return res.status(400).json({ error: 'Incorrect current password.' });
      }
    }

    user.password = new_password;
    await user.save();

    return res.json({
      success: true,
      message: 'Password changed successfully.',
    });
  } catch (error) {
    next(error);
  }
};

export const googleLogin = async (req, res, next) => {
  try {
    const { credential } = req.body;

    if (!credential || !config.supabase.jwtSecret) {
      return res.status(401).json({
        error: 'Verified OAuth token is required.',
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(credential, config.supabase.jwtSecret, {
        algorithms: ['HS256'],
      });
    } catch {
      return res.status(401).json({ error: 'Invalid or expired OAuth credential token.' });
    }

    const rawEmail = decoded?.email || decoded?.user_metadata?.email;
    const isEmailVerified =
      decoded?.email_verified === true ||
      decoded?.user_metadata?.email_verified === true ||
      Boolean(decoded?.app_metadata?.provider && decoded.app_metadata.provider !== 'email');

    if (!rawEmail || !isEmailVerified) {
      return res.status(401).json({ error: 'Verified email is required for OAuth login.' });
    }

    const email = rawEmail.toLowerCase();
    const meta = decoded.user_metadata || {};
    const name = meta.full_name || meta.name || '';
    const avatar = meta.avatar_url || meta.picture || null;

    let user = await User.findOne({ email }).populate('profile');

    if (!user) {
      let username = email.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
      const existingUser = await User.findOne({ username });
      if (existingUser) {
        username = `${username}_${Math.floor(1000 + Math.random() * 9000)}`;
      }

      user = await User.create({
        email,
        username,
        first_name: name.split(' ')[0] || '',
        last_name: name.split(' ').slice(1).join(' ') || '',
      });

      const profile = await Profile.create({
        user: user._id,
        profile_picture: avatar,
      });
      user.profile = profile;
    } else if (!user.profile) {
      const profile = await Profile.create({ user: user._id, profile_picture: avatar });
      user.profile = profile;
    }

    const token = generateToken(user._id);
    const formattedUser = await populateUserCounts(user, user._id);

    return res.json({
      user: formattedUser,
      token,
      access_token: token,
    });
  } catch (error) {
    next(error);
  }
};

export const logout = async (req, res) => {
  return res.json({
    success: true,
    message: 'Logged out successfully.',
  });
};

export default {
  register,
  login,
  googleLogin,
  getMe,
  logout,
  changePassword,
};
