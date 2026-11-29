import { parseCloudinaryUrl } from '../../src/services/storageService.js';
import {
  enqueueMediaCleanup,
  hasRemainingReferences,
  cleanupExpiredStories,
  processPendingCleanupJobs,
} from '../../src/services/mediaCleanupService.js';
import setupTestDB from '../setup.js';
import Post from '../../src/models/Post.js';
import Story from '../../src/models/Story.js';
import MediaCleanupJob from '../../src/models/MediaCleanupJob.js';

setupTestDB();

describe('Media Cleanup Service & Cloudinary Lifecycle', () => {
  it('parses legacy Cloudinary URLs into public_id and resource_type', () => {
    const img = parseCloudinaryUrl(
      'https://res.cloudinary.com/demo/image/upload/v17123456/vibehub/posts/media/abc123.webp'
    );
    expect(img).toEqual({
      public_id: 'vibehub/posts/media/abc123',
      resource_type: 'image',
    });

    const vid = parseCloudinaryUrl(
      'https://res.cloudinary.com/demo/video/upload/f_auto,q_auto/v123/vibehub/stories/clip.mp4'
    );
    expect(vid).toEqual({
      public_id: 'vibehub/stories/clip',
      resource_type: 'video',
    });

    expect(parseCloudinaryUrl('https://images.unsplash.com/photo-123.jpg')).toBeNull();
  });

  it('ignores external non-managed URLs and deduplicates pending jobs', async () => {
    const ext = await enqueueMediaCleanup({
      mediaUrl: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde',
      sourceType: 'profile_avatar',
    });
    expect(ext).toBeNull();

    const url = 'https://res.cloudinary.com/demo/image/upload/v1/vibehub/posts/media/test1.jpg';
    const job1 = await enqueueMediaCleanup({ mediaUrl: url, sourceType: 'post', sourceId: 'p1' });
    const job2 = await enqueueMediaCleanup({ mediaUrl: url, sourceType: 'post', sourceId: 'p1' });

    expect(job1).toBeTruthy();
    expect(job2._id.toString()).toBe(job1._id.toString());
  });

  it('skips deletion when media is still referenced by another post', async () => {
    const sharedUrl = 'https://res.cloudinary.com/demo/image/upload/v1/vibehub/posts/media/shared.jpg';
    await Post.create({ author: 'user-1', content: 'Shared', media: sharedUrl, media_type: 'image' });

    expect(await hasRemainingReferences(sharedUrl, 'vibehub/posts/media/shared')).toBe(true);

    await enqueueMediaCleanup({ mediaUrl: sharedUrl, sourceType: 'post', sourceId: 'p-deleted' });
    await processPendingCleanupJobs(5);

    const job = await MediaCleanupJob.findOne({ media_url: sharedUrl });
    expect(job.status).toBe('skipped');
  });

  it('cleans up expired 24-hour stories and enqueues their media', async () => {
    const expiredUrl = 'https://res.cloudinary.com/demo/image/upload/v1/vibehub/stories/old.jpg';
    await Story.create({
      author: 'user-1',
      media: expiredUrl,
      media_type: 'image',
      expires_at: new Date(Date.now() - 60_000),
    });

    const cleanedCount = await cleanupExpiredStories();
    expect(cleanedCount).toBe(1);
    expect(await Story.countDocuments({})).toBe(0);

    const job = await MediaCleanupJob.findOne({ media_url: expiredUrl });
    expect(job).toBeTruthy();
    expect(job.source_type).toBe('story');
  });
});
