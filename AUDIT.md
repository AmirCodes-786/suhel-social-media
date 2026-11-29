# VibeHub Codebase Security, Architecture & Performance Audit

**Date:** 2026-11-29  
**Scope:** Full-stack audit of `backend/` (Node.js / Express / MongoDB) and `vibehub_frontend/` (React 19 / Vite 8 / TanStack Query v5 / Tailwind CSS v4).

---

## 1. Critical Security Findings

### 1.1 Insecure Supabase JWT Decoding Fallback (`backend/src/middleware/auth.js`)
- **Severity:** CRITICAL
- **Location:** `backend/src/middleware/auth.js:12-38` (`verifySupabaseToken`) and `180-189` (`optionalAuth`).
- **Finding:** Although the comment at line 118 states `NEVER uses jwt.decode() — signature MUST be cryptographically verified`, `verifySupabaseToken` falls back to `jwt.decode(token)` (lines 24-32) whenever `config.supabase.jwtSecret` is missing OR whenever `jwt.verify(token, config.supabase.jwtSecret)` throws (e.g., forged signature, wrong algorithm, tampered `sub`/`email` claims).
- **Impact:** Any attacker can craft an unsigned or arbitrarily signed JWT with `{ "sub": "<victim-id>", "email": "<victim-email>", "exp": 9999999999 }` and authenticate as any user—or trigger `resolveSupabaseUser` to auto-create/link accounts!
- **Remediation:** Remove the `jwt.decode()` fallback completely. Require cryptographic verification via `SUPABASE_JWT_SECRET` (HS256) or Supabase JWKS/ES256 verification if applicable, with explicit algorithm allowlisting.

### 1.2 Unsafe Account Linking & Privilege Escalation Risks
- **Location:** `backend/src/middleware/auth.js:44-53` (`resolveSupabaseUser`), `backend/src/controllers/authController.js:148-206` (`googleLogin`).
- **Finding 1 (`googleLogin`):** `POST /api/auth/google` accepts raw `{ email, name, avatar_url }` in `req.body` (lines 161-165) or decodes `credential` with `jwt.decode(credential)` (line 154) without verifying Google's signature or requiring authentication. Anyone can send `POST /api/auth/google` with `{ "email": "victim@example.com" }` and receive a valid native JWT for that victim's account!
- **Finding 2 (`resolveSupabaseUser`):** Links an existing MongoDB user by `email` even if the Supabase token's `email_verified` claim is not verified, and `auth.js` issues a fresh native JWT (`X-VibeHub-Token`) on every authenticated request.
- **Remediation:** Disable unverified `bodyEmail` / `jwt.decode` login in `googleLogin` (require verified token or authenticated Supabase session); require `email_verified !== false` (or verified provider) before linking by email.

### 1.3 Unauthenticated Local `/uploads` & Missing File Content Validation
- **Location:** `backend/src/app.js:46`, `backend/src/middleware/upload.js:21-38`, `backend/src/controllers/postController.js:79-95`, `backend/src/controllers/chatController.js:248-264`, `backend/src/controllers/storyController.js:85-95`.
- **Finding:**
  1. `upload.js` only checks `file.mimetype` (client-supplied header, trivially spoofable) and allows `image/svg+xml` (stored XSS risk if served inline from `/uploads`).
  2. `createPost`, `sendMessage`, and `createStory` accept arbitrary `req.body.media` URLs without validating URL scheme/origin.
  3. `/uploads` is served statically without `X-Content-Type-Options: nosniff` or SVG sandboxing.
  4. Deleting posts, stories, or messages does not clean up local uploaded files or Cloudinary assets.

---

## 2. Authentication Lifecycle & State Findings

### 2.1 StrictMode Double-Init & Race Conditions (`vibehub_frontend/src/context/AuthContext.jsx`)
- **Location:** `AuthContext.jsx:63, 138-250`
- **Finding:**
  - `initRef = useRef(false)` prevents re-running `useEffect` in React 19 StrictMode: on StrictMode's simulated unmount/remount, the first mount's cleanup sets `mounted = false`, while the second mount hits `if (initRef.current) return` and **never registers `onAuthStateChange` or completes `initializeAuth`!**
  - Calling `fetchProfile` inside `onAuthStateChange` synchronously awaits network calls inside the Supabase auth callback, risking Supabase client deadlock/re-entrancy.
  - `safetyTimeout` (2500ms) can set `loading = false` while `initializeAuth` is still in flight, causing a premature redirect to `/login`.

---

## 3. Routing, Caching & Data Isolation Findings

### 3.1 Non-Persistent Shell & Page-Level Remounting (`vibehub_frontend/src/App.jsx`)
- **Location:** `App.jsx:46-70`, and every page (`Feed.jsx`, `Explore.jsx`, `Messages.jsx`, `Notifications.jsx`, `Profile.jsx`, `Settings.jsx`, `PostDetail.jsx`)
- **Finding:** Each page renders its own `<header>` and `<Sidebar />`. `<AnimatePresence mode="wait">` with `key={location.pathname}` unmounts and remounts the entire sidebar and header on every route change, causing layout flicker and losing scroll/nav state. No route prefetching or scroll restoration exists.

### 3.2 Global `placeholderData` & Cache Leakage (`vibehub_frontend/src/context/QueryProvider.jsx`)
- **Location:** `QueryProvider.jsx:18`
- **Finding:** `placeholderData: (previousData) => previousData` is configured globally. When switching profiles (`/profile/alice` -> `/profile/bob`) or conversations, stale data from the previous entity can flash briefly.
- **Location:** `Messages.jsx:123` (`['friends-following', user?.username]`) — not scoped by `currentUserId` if username changes, and `Profile.jsx:177` invalidates `['profile', targetUsername]` without `currentUserId` consistency.

### 3.3 Fragmented Feed Pagination (`vibehub_frontend/src/pages/Feed.jsx`)
- **Location:** `Feed.jsx:29-89, 139-176`
- **Finding:** Combines TanStack `useQuery` (`initialFeedPosts`) with manual `useState` (`extraPosts`, `extraNextCursor`, `extraHasMore`). Refetching `initialFeedPosts` does not reset or reconcile `extraPosts`, leading to duplicate posts, stale cursors, and broken optimistic updates across pages.
- **Backend cursor (`postController.js:45-56, 122-133`):** Uses `createdAt < cursorDate` only (not a compound `{ createdAt, _id }` cursor), which can skip or duplicate posts sharing the same timestamp.

---

## 4. Realtime Chat & API Resilience Findings

### 4.1 Disconnected Supabase Realtime + Aggressive Polling
- **Location:** `Messages.jsx:71, 116, 203-229`, `Explore.jsx:75-95`, `Profile.jsx:118-138`, `Feed.jsx:135`.
- **Finding:** `Messages.jsx`, `Explore.jsx`, and `Profile.jsx` subscribe to `supabase.channel(...).on('postgres_changes', ...)` even though data is stored in MongoDB and the Supabase project is unreachable (`ENOTFOUND`). Meanwhile, `Messages.jsx` polls `/messages` every 4s and `/conversations` every 10s, and `Feed.jsx` polls badges every 30s—even when tabs are backgrounded.
- **Remediation:** Implement authenticated Server-Sent Events (SSE) or WebSocket realtime stream on the Express/MongoDB backend (`/api/realtime/stream` or `ws`), with visibility-aware controlled polling fallback when disconnected.

### 4.2 API Client Resilience (`vibehub_frontend/src/api.js`)
- **Location:** `api.js:186-228`
- **Finding:** Retries GET requests with fixed 2s/4s backoff without jitter, does not pass `AbortSignal` / cancellation support cleanly for route transitions, and has no offline queue/recovery event coordination.

---

## 5. Database & Backend Query Findings

- **Duplicate 1-on-1 Conversations (`backend/src/models/Conversation.js`, `chatController.js:117-145`):** No unique participant key exists on `Conversation`, so concurrent `POST /api/chat/conversations` requests can create duplicate 1-on-1 conversations for the same pair of users.
- **Unbounded Queries & Missing Projections:**
  - `userController.js:183, 206` (`getFollowers`, `getFollowing`): Unbounded `.find()` without pagination or limit.
  - `postController.js:159` (`getTrendingFeed`): Loads full documents in memory and sorts in JS instead of using MongoDB aggregation/projection.
  - `userController.js:227` (`searchUsers`): `new RegExp(query, 'i')` does not escape regex metacharacters (ReDoS / regex injection risk).
- **Counter Consistency:** `Post.likes_count` and `Post.comments_count` can drift if concurrent operations or partial failures occur; `likePost` updates `$inc` separately from `Like.create` without handling `11000` duplicate key races.

---

## 6. Frontend Bundle, Virtualization & Three.js Findings

- **Bundle Bloat:**
  - `Messages.jsx` chunk is `363.31 kB` (`90.47 kB` gzip) because `emoji-picker-react` is imported statically in `ChatComposer.jsx`.
  - `vendor-three` is `543.91 kB` (`135.11 kB` gzip) and `ThreeAuthBackground.jsx` runs a full `RoomEnvironment` + `PMREMGenerator` + `MeshPhysicalMaterial` loop regardless of `prefers-reduced-motion`, low-end hardware (`deviceMemory`/`hardwareConcurrency`), or tab visibility.
- **Long Lists:** `Feed.jsx` renders all accumulated posts in the DOM (`MAX_EXTRA_POSTS = 200`); `Messages.jsx` renders all messages in the active conversation without windowing/virtualization.
- **ESLint Errors:** `npm run lint` reports `78 problems (74 errors, 4 warnings)`, including `react-hooks/set-state-in-effect` and unused variables.
