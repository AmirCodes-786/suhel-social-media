# VibeHub Baseline Metrics

**Recorded:** 2026-11-29  
**Environment:** Windows, Node.js, Vite 8.0.13, Jest 29.7.0 (with `mongodb-memory-server`).

---

## 1. Test Suite Baseline

### Backend (`npm --prefix backend test`)
- **Test Suites:** 11 passed, 11 total
- **Tests:** 37 passed, 37 total
- **Execution Time:** 28.727 s
- **Suites:**
  - `tests/app.test.js`
  - `tests/auth.test.js`
  - `tests/chat.test.js`
  - `tests/formatters.test.js`
  - `tests/notifications.test.js`
  - `tests/posts.test.js`
  - `tests/stories.test.js`
  - `tests/users.test.js`
  - `tests/unit/authMiddleware.test.js`
  - `tests/unit/errorHandler.test.js`
  - `tests/unit/security.test.js`

### Frontend Linter (`npm --prefix vibehub_frontend run lint`)
- **Total Problems:** 78 (74 errors, 4 warnings)
- **Primary Categories:** `no-unused-vars`, `react-hooks/set-state-in-effect`, `react-hooks/exhaustive-deps`.

---

## 2. Frontend Production Build Baseline (`npm --prefix vibehub_frontend run build`)

- **Build Time:** 993 ms
- **Modules Transformed:** 2,325

| Asset | Raw Size | Gzip Size | Notes |
| --- | --- | --- | --- |
| `dist/index.html` | 1.66 kB | 0.79 kB | |
| `dist/assets/index-*.css` | 88.31 kB | 13.25 kB | |
| `dist/assets/index-*.js` | 46.17 kB | 14.03 kB | App entry |
| `dist/assets/vendor-three-*.js` | 543.91 kB | 135.11 kB | Three.js + RoomEnvironment |
| `dist/assets/Messages-*.js` | 363.31 kB | 90.47 kB | Includes eager `emoji-picker-react` |
| `dist/assets/vendor-db-*.js` | 242.04 kB | 67.07 kB | `@supabase/supabase-js` + `axios` |
| `dist/assets/vendor-react-*.js` | 230.66 kB | 73.84 kB | React, ReactDOM, Router |
| `dist/assets/vendor-ui-*.js` | 139.70 kB | 46.28 kB | `lucide-react` + `framer-motion` |
| `dist/assets/Profile-*.js` | 31.77 kB | 6.59 kB | |
| `dist/assets/Feed-*.js` | 30.99 kB | 7.91 kB | |
| `dist/assets/Settings-*.js` | 23.75 kB | 4.52 kB | |
| `dist/assets/PostCard-*.js` | 17.67 kB | 4.66 kB | |
| `dist/assets/CreatePostModal-*.js` | 15.67 kB | 4.93 kB | |
| `dist/assets/supabaseService-*.js` | 15.65 kB | 3.86 kB | |

---

## 3. Architecture & Runtime Baseline

- **Authentication:**
  - Native JWT + MongoDB: Working.
  - Supabase Auth (`tjyrrdhzpslrwkacvhki.supabase.co`): Unreachable (`ENOTFOUND`).
  - `verifySupabaseToken` in `backend/src/middleware/auth.js`: Falls back to unverified `jwt.decode()`.
  - `POST /api/auth/google`: Accepts unverified `req.body.email` and `jwt.decode(credential)`.
- **Realtime & Polling:**
  - Realtime: Broken (subscribes to unreachable Supabase `postgres_changes`).
  - Polling intervals: Messages `4s`, Conversations `10s`, Unread badges `30s` (unbounded, even when hidden).
- **Pagination:**
  - Feed: Hybrid `useQuery` + `useState` (`extraPosts`), single `createdAt` cursor.
- **Lighthouse / Core Web Vitals:**
  - Not yet measured in headless Chrome in this environment (to be documented after local preview verification).
