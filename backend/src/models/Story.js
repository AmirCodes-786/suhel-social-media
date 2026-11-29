import mongoose from 'mongoose';

const storySchema = new mongoose.Schema(
  {
    author: {
      type: String,
      ref: 'User',
      required: true,
      index: true,
    },
    media: {
      type: String,
      required: [true, 'Media is required for story'],
    },
    media_meta: {
      public_id: { type: String, default: null },
      asset_id: { type: String, default: null },
      resource_type: { type: String, default: null },
      secure_url: { type: String, default: null },
    },
    media_type: {
      type: String,
      enum: ['image', 'video'],
      default: 'image',
    },
    expires_at: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
      index: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

storySchema.index({ author: 1, expires_at: 1 });

storySchema.virtual('id').get(function () {
  return this._id.toString();
});

storySchema.virtual('viewers', {
  ref: 'StoryViewer',
  localField: '_id',
  foreignField: 'story',
});

const Story = mongoose.model('Story', storySchema);
export default Story;
