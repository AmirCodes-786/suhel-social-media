# VibeHub Production Optimization Changelog

**Date:** 2026-11-29  
**Baseline:** [BASELINE.md](./BASELINE.md) | **Audit:** [AUDIT.md](./AUDIT.md) | **Plan:** [OPTIMIZATION_PLAN.md](./OPTIMIZATION_PLAN.md)

---

## Phase 1: Security & Authentication Hardening
- **`backend/src/middleware/auth.js`**
  - Removed insecure `jwt.decode()` fallback in `verifySupabaseToken`; now requires `SUPABASE_JWT_SECRET` and cryptographic `HS256` verification via `jwt.verify()`.
  - Hardened `resolveSupabaseUser` so email-based account linking only occurs when the token's email is verified.
- **`backend/src/controllers/authController.js`**
  - Secured `POST /api/auth/google`: removed unverified `bodyEmail` and `jwt.decode(credential)` bypasses; requires cryptographically verified token with verified email.
  - Enforced minimum 6-character password length on `register`.
- **`backend/src/middleware/upload.js` & `backend/src/services/storageService.js`**
  - Removed `image/svg+xml` from allowed upload MIME types to prevent stored XSS.
  - Added magic-byte file signature validation (`validateMagicBytes`) for JPEG, PNG, GIF, WebP, MP4, QuickTime, and WebM.
  - Added `sanitizeMediaUrl` to reject `javascript:` / `data:` URLs and `deleteMediaFile` for safe local upload cleanup on delete.
- **`backend/src/app.js`**
  - Added `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'` headers to `/uploads` static serving.
- **`backend/src/controllers/postController.js`, `storyController.js`, `chatController.js`, `userController.js`**
  - Applied `sanitizeMediaUrl` to direct URL inputs and `deleteMediaFile` when deleting posts, stories, and messages.
- **`vibehub_frontend/src/context/AuthContext.jsx`**
  - Fixed React 19 StrictMode initialization lifecycle (`cancelled` flag + `requestVersionRef` stale-response guard).
  - Deferred `fetchProfile` outside `supabase.auth.onAuthStateChange` to prevent auth callback lock deadlocks.
- **`backend/tests/unit/authMiddleware.test.js` & `backend/tests/auth.test.js`**
  - Added regression tests verifying forged/unsigned Supabase JWTs and unverified `/api/auth/google` payloads are rejected with `401`.

## Phase 2: Persistent App Shell, Routing & Cache Isolation
- **`vibehub_frontend/src/components/AppShell.jsx` & `vibehub_frontend/src/App.jsx`**
  - Implemented persistent `AppShell` layout route using `<Outlet />` so `<Sidebar />` and `<CreatePostModal />` persist across protected routes without remounting/flickering.
  - Moved `<RouteErrorBoundary>` and `<Suspense>` to content-level inside `AppShell`, added route scroll restoration, and added `prefetchRoute()` on sidebar link hover/focus (`vibehub_frontend/src/components/Sidebar.jsx`).
  - Removed duplicate `<Sidebar />` instances from `Feed.jsx`, `Explore.jsx`, `Messages.jsx`, `Notifications.jsx`, `Profile.jsx`, `Settings.jsx`, and `PostDetail.jsx`.
- **`vibehub_frontend/src/context/QueryProvider.jsx`**
  - Removed global `placeholderData: (previousData) => previousData` to eliminate cross-entity/cross-user stale data flashes.
  - Updated `cacheHelpers` (`updateFeedPost`, `removeFeedPost`, `prependFeedPost`) to support `useInfiniteQuery` page structures.
- **`vibehub_frontend/src/pages/Feed.jsx` & `backend/src/controllers/postController.js`**
  - Replaced fragmented `useQuery` + `useState(extraPosts)` pagination with `useInfiniteQuery`, post deduplication, and compound `{ createdAt, _id }` cursors.

## Phase 3: Realtime Messaging & API Resilience
- **`backend/src/services/realtimeBus.js` & `backend/src/routes/realtimeRoutes.js` & `backend/src/app.js`**
  - Implemented an authenticated Server-Sent Events (SSE) realtime bus (`/api/realtime/ticket` + `/api/realtime/stream`) with short-lived 60s stream tickets, per-user connection caps, 25s heartbeats, and compression bypass.
  - Wired realtime event emission into `chatController.js` (`message:new`, `message:deleted`) and `notificationService.js` (`notification:new`).
- **`vibehub_frontend/src/utils/realtimeClient.js`, `AppShell.jsx`, `Messages.jsx`, `Explore.jsx`, `Profile.jsx`**
  - Replaced unreachable Supabase `postgres_changes` subscriptions with `realtimeClient` connected to the Express/MongoDB SSE stream.
  - Switched `Messages.jsx` polling from fixed `4s`/`10s` to visibility-aware `12s`/`15s` fallback active only when SSE is disconnected and the tab is visible.
- **`vibehub_frontend/src/api.js`**
  - Added randomized jitter to GET retry backoff and ensured `ERR_CANCELED` (aborted) requests are never retried.

## Phase 4: MongoDB & Backend Query Optimization
- **`backend/src/models/Post.js`, `Follow.js`, `Conversation.js`**
  - Added compound indexes `{ createdAt: -1, _id: -1 }` and `{ author: 1, createdAt: -1, _id: -1 }` on `Post`, `{ following: 1, follower: 1 }` on `Follow`, and unique sparse `participant_key` on `Conversation`.
- **`backend/src/controllers/chatController.js`**
  - Added deterministic `participant_key` (`[idA, idB].sort().join(':')`) lookup and `11000` race handling in `createConversation` to prevent duplicate 1-on-1 conversations.
- **`backend/src/controllers/userController.js`**
  - Escaped regex metacharacters in `searchUsers` and added bounded `limit`/`offset` pagination to `getFollowers` and `getFollowing`.
- **`backend/src/controllers/postController.js`**
  - Converted `getTrendingFeed` to a MongoDB aggregation pipeline and added duplicate-key (`11000`) guard in `likePost` for atomic counter consistency.

## Phase 5: Bundle, Virtualization, Media & Three.js Optimization
- **`vibehub_frontend/src/components/chat/ChatComposer.jsx`**
  - Lazy-loaded `emoji-picker-react` on demand inside `<Suspense>`.
- **`vibehub_frontend/src/components/chat/MessageBubble.jsx`**
  - Added CSS paint containment (`contentVisibility: 'auto'`, `containIntrinsicSize: 'auto 64px'`), explicit avatar dimensions (`width={28} height={28}`), and `decoding="async"`.
- **`vibehub_frontend/src/components/ThreeAuthBackground.jsx`**
  - Skips WebGL initialization on `<1024px` viewports or `prefers-reduced-motion: reduce`, adapts DPR/geometry segments on low-core/low-memory devices, and pauses `requestAnimationFrame` when the tab is hidden.

---

## Before / After Metrics

| Metric | Baseline | After Optimization | Delta |
| --- | --- | --- | --- |
| Backend Test Suites | 11/11 passed (37 tests) | 11/11 passed (39 tests) | +2 security tests |
| `Messages` JS Chunk (raw) | `363.31 kB` | `30.82 kB` | **-91.5%** |
| `Messages` JS Chunk (gzip) | `90.47 kB` | `8.39 kB` | **-90.7%** |
| `emoji-picker-react` Loading | Eager in `Messages` | Lazy chunk (`333.21 kB` / `82.57 kB` gzip) | On-demand only |
| Chat Polling | Fixed `4s` / `10s` | SSE push + `12s`/`15s` visible-only fallback | Bounded & realtime |
| Auth JWT Verification | `jwt.decode()` fallback | Strict `HS256` `jwt.verify()` | Forged JWTs rejected |
