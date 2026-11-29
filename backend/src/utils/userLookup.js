import User from '../models/User.js';

/**
 * Resolve a User document consistently from a route parameter that may be:
 * - 'me' (resolved via currentUserId)
 * - a username (case-insensitive)
 * - a user _id (UUID / string)
 */
export const resolveUserByIdentifier = async (
  identifier,
  { currentUserId = null, populateProfile = false } = {}
) => {
  if (!identifier || typeof identifier !== 'string') return null;

  const trimmed = identifier.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === 'undefined' || lower === 'null') {
    return null;
  }

  const withProfile = (query) => (populateProfile ? query.populate('profile') : query);

  if (lower === 'me') {
    if (!currentUserId) return null;
    return withProfile(User.findById(currentUserId));
  }

  let user = await withProfile(User.findOne({ username: lower }));
  if (!user) {
    user = await withProfile(User.findById(trimmed)).catch(() => null);
  }

  return user || null;
};

export default resolveUserByIdentifier;
