import MediaCleanupJob from '../models/MediaCleanupJob.js';
import Post from '../models/Post.js';
import Story from '../models/Story.js';
import StoryViewer from '../models/StoryViewer.js';
import Message from '../models/Message.js';
import Profile from '../models/Profile.js';
import {
  deleteMediaFile,
  parseCloudinaryUrl,
  destroyCloudinaryAsset,
} from './storageService.js';

const isManagedMediaUrl = (mediaUrl) => {
  if (!mediaUrl || typeof mediaUrl !== 'string') return false;
  return mediaUrl.startsWith('/uploads/') || mediaUrl.includes('res.cloudinary.com');
};

/**
 * Check if any Post, Story, Message, or Profile still references this media asset.
 */
export const hasRemainingReferences = async (mediaUrl, publicId = null) => {
  const urlOrPublicId = publicId
    ? [{ media: mediaUrl }, { 'media_meta.public_id': publicId }]
    : [{ media: mediaUrl }];

  const profileOrQueries = publicId
    ? [
        { profile_picture: mediaUrl },
        { cover_picture: mediaUrl },
        { 'profile_picture_meta.public_id': publicId },
        { 'cover_picture_meta.public_id': publicId },
      ]
    : [{ profile_picture: mediaUrl }, { cover_picture: mediaUrl }];

  const [postCount, storyCount, msgCount, profileCount] = await Promise.all([
    Post.countDocuments({ $or: urlOrPublicId }),
    Story.countDocuments({ $or: urlOrPublicId }),
    Message.countDocuments({ $or: urlOrPublicId }),
    Profile.countDocuments({ $or: profileOrQueries }),
  ]);

  return postCount + storyCount + msgCount + profileCount > 0;
};

/**
 * Enqueue a persistent media cleanup job (idempotent, non-blocking).
 * Safely ignores external URLs (e.g. default avatars, Google OAuth pictures).
 */
export const enqueueMediaCleanup = async ({
  mediaUrl,
  meta = null,
  sourceType = 'orphan',
  sourceId = null,
  ownerId = null,
}) => {
  if (!isManagedMediaUrl(mediaUrl)) {
    return null;
  }

  let publicId = meta?.public_id || null;
  let assetId = meta?.asset_id || null;
  let resourceType = meta?.resource_type || null;

  if (mediaUrl.startsWith('/uploads/')) {
    resourceType = 'local';
  } else if (!publicId) {
    const parsed = parseCloudinaryUrl(mediaUrl);
    if (!parsed) return null;
    publicId = parsed.public_id;
    resourceType = parsed.resource_type;
  }

  if (!resourceType) resourceType = 'image';

  // Idempotency: avoid duplicate pending jobs for the same asset
  const existingFilter = publicId
    ? { public_id: publicId, status: { $in: ['pending', 'processing'] } }
    : { media_url: mediaUrl, status: { $in: ['pending', 'processing'] } };

  const existing = await MediaCleanupJob.findOne(existingFilter);
  if (existing) {
    return existing;
  }

  const job = await MediaCleanupJob.create({
    media_url: mediaUrl,
    public_id: publicId,
    asset_id: assetId,
    resource_type: resourceType,
    source_type: sourceType,
    source_id: sourceId ? sourceId.toString() : null,
    owner_id: ownerId ? ownerId.toString() : null,
    status: 'pending',
    next_attempt_at: new Date(),
  });

  // Process asynchronously without blocking the user's HTTP response
  if (process.env.NODE_ENV !== 'test') {
    setImmediate(() => {
      processPendingCleanupJobs(5).catch((err) => {
        console.warn('[MediaCleanup] Background process error:', err?.message || err);
      });
    });
  }

  return job;
};

/**
 * Process due MediaCleanupJob items with bounded retries & exponential backoff.
 */
export const processPendingCleanupJobs = async (batchSize = 10) => {
  const now = new Date();
  let processed = 0;

  for (let i = 0; i < batchSize; i++) {
    const job = await MediaCleanupJob.findOneAndUpdate(
      {
        status: 'pending',
        next_attempt_at: { $lte: now },
      },
      { $set: { status: 'processing' } },
      { sort: { next_attempt_at: 1 }, new: true }
    );

    if (!job) break;
    processed++;

    try {
      const stillReferenced = await hasRemainingReferences(job.media_url, job.public_id);
      if (stillReferenced) {
        job.status = 'skipped';
        job.completed_at = new Date();
        await job.save();
        continue;
      }

      if (job.resource_type === 'local' || job.media_url.startsWith('/uploads/')) {
        deleteMediaFile(job.media_url);
      } else if (job.public_id) {
        await destroyCloudinaryAsset(job.public_id, job.resource_type);
      }

      job.status = 'completed';
      job.completed_at = new Date();
      job.last_error = null;
      await job.save();
    } catch (err) {
      const nextAttempts = (job.attempts || 0) + 1;
      job.attempts = nextAttempts;
      job.last_error = err?.message || 'Cleanup failed';

      if (nextAttempts >= (job.max_attempts || 5)) {
        job.status = 'failed';
      } else {
        const backoffMs = Math.pow(2, nextAttempts) * 15000;
        job.status = 'pending';
        job.next_attempt_at = new Date(Date.now() + backoffMs);
      }
      await job.save();
    }
  }

  return processed;
};

/**
 * Delete expired 24-hour stories and enqueue their media for cleanup.
 */
export const cleanupExpiredStories = async (limit = 50) => {
  const now = new Date();
  const expiredStories = await Story.find({ expires_at: { $lte: now } }).limit(limit);
  if (expiredStories.length === 0) return 0;

  const expiredIds = expiredStories.map((s) => s._id);
  await Promise.all([
    StoryViewer.deleteMany({ story: { $in: expiredIds } }),
    Story.deleteMany({ _id: { $in: expiredIds } }),
  ]);

  for (const story of expiredStories) {
    if (story.media) {
      await enqueueMediaCleanup({
        mediaUrl: story.media,
        meta: story.media_meta,
        sourceType: 'story',
        sourceId: story._id,
        ownerId: story.author,
      });
    }
  }

  return expiredStories.length;
};

let cleanupInterval = null;
let startupTimer = null;

export const startMediaCleanupWorker = () => {
  if (process.env.NODE_ENV === 'test' || cleanupInterval) return;

  // Recover any pending jobs & expired stories shortly after server startup
  startupTimer = setTimeout(() => {
    cleanupExpiredStories().catch(() => {});
    processPendingCleanupJobs(20).catch(() => {});
  }, 3000);
  startupTimer.unref?.();

  // Periodic sweep every 5 minutes
  cleanupInterval = setInterval(() => {
    cleanupExpiredStories().catch(() => {});
    processPendingCleanupJobs(20).catch(() => {});
  }, 5 * 60 * 1000);
  cleanupInterval.unref?.();
};

export const stopMediaCleanupWorker = () => {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
};

export default {
  enqueueMediaCleanup,
  processPendingCleanupJobs,
  cleanupExpiredStories,
  hasRemainingReferences,
  startMediaCleanupWorker,
  stopMediaCleanupWorker,
};
