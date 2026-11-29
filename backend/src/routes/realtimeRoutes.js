import express from 'express';
import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import { authenticate } from '../middleware/auth.js';
import { addClient, removeClient } from '../services/realtimeBus.js';

const router = express.Router();

// Issue a short-lived (60s) SSE ticket so the primary JWT never appears in URL query params
router.post('/ticket', authenticate, (req, res) => {
  const ticket = jwt.sign(
    { id: req.userId, scope: 'sse' },
    config.jwt.secret,
    { expiresIn: '60s' }
  );
  return res.json({ ticket });
});

// Authenticated Server-Sent Events stream
router.get('/stream', (req, res) => {
  const ticket = req.query.ticket;
  if (!ticket || typeof ticket !== 'string') {
    return res.status(401).json({ detail: 'Realtime stream ticket is required.' });
  }

  let decoded;
  try {
    decoded = jwt.verify(ticket, config.jwt.secret);
  } catch {
    return res.status(401).json({ detail: 'Invalid or expired realtime stream ticket.' });
  }

  if (!decoded?.id || decoded?.scope !== 'sse') {
    return res.status(401).json({ detail: 'Invalid realtime stream ticket scope.' });
  }

  const userId = decoded.id.toString();

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Send initial connected event
  res.write(`event: connected\ndata: ${JSON.stringify({ userId, ts: Date.now() })}\n\n`);

  addClient(userId, res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      removeClient(userId, res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    removeClient(userId, res);
  });
});

export default router;
