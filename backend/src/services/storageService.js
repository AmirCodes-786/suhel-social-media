import { v2 as cloudinary } from 'cloudinary';
import fs from 'fs';
import path from 'path';
import config from '../config/index.js';

if (config.cloudinary.isConfigured) {
  cloudinary.config({
    cloud_name: config.cloudinary.cloudName,
    api_key: config.cloudinary.apiKey,
    api_secret: config.cloudinary.apiSecret,
  });
}

// Ensure local uploads directory exists
if (!fs.existsSync(config.uploadDir)) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
}

/**
 * Validate file magic bytes against declared mimetype to prevent spoofed uploads.
 */
export const validateMagicBytes = (filePath, mimetype) => {
  if (!filePath || !fs.existsSync(filePath)) return false;

  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(16);
  try {
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    if (bytesRead < 4) return false;
  } finally {
    fs.closeSync(fd);
  }

  // JPEG: FF D8 FF
  if (mimetype === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (mimetype === 'image/png') {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  // GIF: "GIF8"
  if (mimetype === 'image/gif') {
    return buf.subarray(0, 4).toString('ascii') === 'GIF8';
  }
  // WebP: "RIFF" + .... + "WEBP"
  if (mimetype === 'image/webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  // MP4 / QuickTime: "ftyp" at offset 4
  if (mimetype === 'video/mp4' || mimetype === 'video/quicktime') {
    return buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  // WebM: EBML header 1A 45 DF A3
  if (mimetype === 'video/webm') {
    return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  }

  return false;
};

/**
 * Sanitize external or local media URLs (rejects javascript:, data:, etc.).
 */
export const sanitizeMediaUrl = (url) => {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed === '[object Object]') return null;
  if (trimmed.startsWith('/uploads/') && !trimmed.includes('..')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
};

/**
 * Safely delete a locally stored uploaded file when its parent entity is removed.
 */
export const deleteMediaFile = (mediaUrl) => {
  if (!mediaUrl || typeof mediaUrl !== 'string' || !mediaUrl.startsWith('/uploads/')) {
    return;
  }
  const filename = path.basename(mediaUrl);
  if (!filename || filename === '.' || filename === '..') return;
  const resolved = path.resolve(config.uploadDir, filename);
  if (!resolved.startsWith(path.resolve(config.uploadDir))) return;
  try {
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch {
    // Ignore cleanup errors
  }
};

export const uploadMedia = async (file, folder = 'vibehub') => {
  if (!file) return null;

  if (file.path && !validateMagicBytes(file.path, file.mimetype)) {
    try {
      fs.unlinkSync(file.path);
    } catch {
      // Ignore cleanup failure
    }
    const err = new Error('Invalid or corrupted media file content.');
    err.statusCode = 400;
    throw err;
  }

  // Cloudinary upload
  if (config.cloudinary.isConfigured && file.path) {
    try {
      const isVideo = file.mimetype && file.mimetype.startsWith('video/');
      const result = await cloudinary.uploader.upload(file.path, {
        folder: `vibehub/${folder}`,
        resource_type: isVideo ? 'video' : 'auto',
      });

      // Cleanup temp local file
      try {
        fs.unlinkSync(file.path);
      } catch {
        // Ignore cleanup failure
      }

      return result.secure_url;
    } catch (error) {
      console.warn('[StorageService] Cloudinary upload failed, falling back to local file URL:', error.message);
    }
  }

  // Local storage fallback: Return relative URL path served by Express
  const filename = path.basename(file.path);
  return `/uploads/${filename}`;
};

export default {
  uploadMedia,
  validateMagicBytes,
  sanitizeMediaUrl,
  deleteMediaFile,
};
