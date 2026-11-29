import mongoose from 'mongoose';

const mediaCleanupJobSchema = new mongoose.Schema(
  {
    media_url: {
      type: String,
      required: true,
    },
    public_id: {
      type: String,
      default: null,
      index: true,
    },
    asset_id: {
      type: String,
      default: null,
    },
    resource_type: {
      type: String,
      enum: ['image', 'video', 'raw', 'local'],
      default: 'image',
    },
    source_type: {
      type: String,
      enum: ['post', 'story', 'profile_avatar', 'profile_cover', 'message', 'orphan'],
      default: 'orphan',
    },
    source_id: {
      type: String,
      default: null,
    },
    owner_id: {
      type: String,
      default: null,
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'completed', 'skipped', 'failed'],
      default: 'pending',
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    max_attempts: {
      type: Number,
      default: 5,
    },
    next_attempt_at: {
      type: Date,
      default: () => new Date(),
      index: true,
    },
    last_error: {
      type: String,
      default: null,
    },
    completed_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

mediaCleanupJobSchema.index({ status: 1, next_attempt_at: 1 });

const MediaCleanupJob = mongoose.model('MediaCleanupJob', mediaCleanupJobSchema);
export default MediaCleanupJob;
