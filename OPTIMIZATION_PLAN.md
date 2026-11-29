# VibeHub Production Optimization Plan

This plan executes sequentially, one phase at a time, with verification after each phase.

---

## Phase 1: Security & Authentication Hardening
- **Backend:**
  - Remove `jwt.decode()` fallback in `backend/src/middleware/auth.js` (`verifySupabaseToken` & `optionalAuth`). Enforce cryptographic `jwt.verify()` with explicit HS256 algorithm and issuer/sub validation.
  - Secure `resolveSupabaseUser`: require verified email before email-based account linking.
  - Secure `POST /api/auth/google` in `backend/src/controllers/authController.js`: remove unverified `bodyEmail` / `jwt.decode(credential)` bypass; require valid Supabase/verified token or reject with 401/400.
  - Harden media uploads (`backend/src/middleware/upload.js`, `storageService.js`, controllers):
    - Validate magic bytes (file signatures) for JPEG, PNG, WebP, GIF, MP4, WebM, MOV.
    - Remove `image/svg+xml` from allowed upload types to prevent stored XSS.
    - Validate `req.body.media` URLs (allow only `http(s)://` or `/uploads/...`, reject `javascript:`/`data:`).
    - Add `X-Content-Type-Options: nosniff` on `/uploads` static serving.
    - Clean up local uploaded files when posts, stories, or messages are deleted.
- **Frontend:**
  - Fix StrictMode lifecycle bug in `AuthContext.jsx` (cleanly reset/handle `initRef` on cleanup, avoid async `fetchProfile` deadlock inside `onAuthStateChange` via `setTimeout(..., 0)` / queued microtask, and cancel stale initialization requests).
  - Add unit & integration tests for forged JWT rejection, `googleLogin` rejection, upload validation, and auth lifecycle.

## Phase 2: Persistent App Shell, Routing & Cache Isolation
- **Frontend:**
  - Introduce a persistent `AppShell` layout route in `App.jsx` with `<Outlet />` so `Sidebar` and top header persist across protected routes without unmounting/flickering.
  - Replace full-screen `Suspense` fallback on route transitions with content-area `Suspense` + `RouteErrorBoundary` + scroll restoration.
  - Add selective route prefetching on sidebar hover/focus.
  - Remove global `placeholderData: (previousData) => previousData` from `QueryProvider.jsx` to prevent cross-user/cross-entity stale data flashes.
  - Scope all query keys by `currentUserId` (including `friends-following`, `profile`, `profile-posts`, `saved-posts`).
  - Replace fragmented `Feed.jsx` `useQuery` + `useState(extraPosts)` with `useInfiniteQuery`, compound `{ createdAt, _id }` cursor, deduplication, and unified optimistic updates.

## Phase 3: Realtime Messaging & API Resilience
- **Backend:**
  - Add authenticated Server-Sent Events (SSE) endpoint `/api/realtime/stream` (authenticated via short-lived stream token or `Authorization` header / query token verified by JWT) + an in-process `realtimeBus` emitting `message:new`, `message:deleted`, `conversation:cleared`, `conversation:read`, `notification:new`, `post:deleted`.
- **Frontend:**
  - Replace broken Supabase `postgres_changes` subscriptions in `Messages.jsx`, `Feed.jsx`, `Explore.jsx`, and `Profile.jsx` with an authenticated `EventSource` / SSE client connected to the Express backend, with automatic reconnect + visibility-aware controlled polling fallback (only when SSE is disconnected and `document.visibilityState === 'visible'`).
  - Enhance `api.js` with exponential backoff + jitter, `AbortSignal` support, and online/offline recovery listeners.

## Phase 4: MongoDB & Backend Query Optimization
- **Backend:**
  - Add compound indexes (`Post` `{ createdAt: -1, _id: -1 }`, `Conversation` `participant_key` unique index for 1-on-1 chats, `Follow` `{ following: 1, follower: 1 }`).
  - Prevent duplicate 1-on-1 conversations atomically via `participant_key` (`[idA, idB].sort().join(':')`) with safe migration/deduplication fallback.
  - Fix regex injection in `searchUsers` (escape regex special chars).
  - Paginate `getFollowers` / `getFollowing`, optimize `getTrendingFeed` with MongoDB aggregation + `.lean()`, and handle `Like` duplicate key (`11000`) atomically so `likes_count` never drifts.

## Phase 5: Bundle, Virtualization, Media & Three.js Optimization
- **Frontend:**
  - Lazy-load `emoji-picker-react` inside `ChatComposer.jsx` (reducing initial `Messages` chunk by ~300 kB).
  - Virtualize/window long lists in `Feed.jsx` and `Messages.jsx` without external heavy dependencies (lightweight windowing or `content-visibility` + bounded DOM window).
  - Optimize `ThreeAuthBackground.jsx`: respect `prefers-reduced-motion`, pause `requestAnimationFrame` when tab is hidden (`visibilitychange`) or offscreen, and adapt pixel ratio & geometry detail on low-core/low-memory devices.
  - Ensure all images have explicit dimensions/aspect ratios to prevent CLS (`<= 0.1`), `loading="lazy"` below the fold, and `decoding="async"`.
  - Clean up ESLint errors across modified files.

## Phase 6: Final Verification & Documentation
- Run full backend test suite, frontend lint, and production build.
- Update `CHANGELOG.md` with all modified files, reasons, test results, and before/after metrics.
