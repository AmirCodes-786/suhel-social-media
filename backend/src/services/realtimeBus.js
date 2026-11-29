// In-process Server-Sent Events (SSE) pub/sub bus keyed by userId.
// Supports multiple tabs per user with bounded connection count and heartbeat.

const MAX_CONNECTIONS_PER_USER = 5;
const clientsByUser = new Map(); // userId -> Set<res>

export const addClient = (userId, res) => {
  const key = userId.toString();
  if (!clientsByUser.has(key)) {
    clientsByUser.set(key, new Set());
  }
  const set = clientsByUser.get(key);

  // Evict oldest connection if user exceeds cap
  if (set.size >= MAX_CONNECTIONS_PER_USER) {
    const oldest = set.values().next().value;
    if (oldest) {
      set.delete(oldest);
      try {
        oldest.end();
      } catch {
        // Ignore close errors
      }
    }
  }

  set.add(res);
};

export const removeClient = (userId, res) => {
  const key = userId.toString();
  const set = clientsByUser.get(key);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) {
    clientsByUser.delete(key);
  }
};

export const emitToUser = (userId, event, payload) => {
  if (!userId) return;
  const set = clientsByUser.get(userId.toString());
  if (!set || set.size === 0) return;

  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try {
      res.write(data);
    } catch {
      removeClient(userId, res);
    }
  }
};

export const emitToUsers = (userIds, event, payload) => {
  if (!Array.isArray(userIds)) return;
  const seen = new Set();
  for (const uid of userIds) {
    const idStr = uid?.toString();
    if (idStr && !seen.has(idStr)) {
      seen.add(idStr);
      emitToUser(idStr, event, payload);
    }
  }
};

export const getConnectedUserCount = () => clientsByUser.size;

export default {
  addClient,
  removeClient,
  emitToUser,
  emitToUsers,
  getConnectedUserCount,
};
