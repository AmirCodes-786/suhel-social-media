# 🚀 VibeHub Deployment Guide

Deploy or update the backend and frontend without deleting your database, existing accounts, or active hosting projects.

> [!CAUTION]
> **NEVER commit real credentials to this file or any tracked file.** All secrets must be configured exclusively through your hosting dashboard's Environment Variables panel.

---

## Phase 1: Deploy the Backend (Render)

We must deploy the backend first so we know what its final URL will be.

1. Go to your **[Render Dashboard](https://dashboard.render.com/)** and create a Web Service, or update the existing VibeHub service.
2. Connect your GitHub repository (`suhel-social-media`) if creating a new service.
3. Configure the service:
   - **Name**: `vibehub-backend-v2` (or whatever you prefer)
   - **Root Directory**: `backend`
   - **Environment**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
4. In **Environment Variables**, configure:
   - `NODE_ENV` = `production`
   - `MONGODB_URI` = *(Your exact MongoDB Atlas connection string: `mongodb+srv://...`)*
   - `JWT_SECRET` = *(A private, high-entropy secret; keep the existing value when updating an existing deployment so current native sessions remain valid.)*
   - `JWT_EXPIRES_IN` = `7d` *(Optional, default is 7d)*
   - `CORS_ORIGIN` = `https://your-frontend.vercel.app` *(or comma-separated list of allowed domains)*
   - `SUPABASE_URL` = *(Your Supabase Project URL; required when Supabase Auth is enabled. The backend derives the issuer and JWKS endpoint from it.)*
   - `SUPABASE_JWT_SECRET` = *(Legacy HS256 only: use the current Supabase JWT secret only if the project still issues legacy HS256 access tokens. Not required for ES256, RS256, or EdDSA signing keys.)*
   - `CLOUDINARY_CLOUD_NAME` = *(Optional, for cloud media storage)*
   - `CLOUDINARY_API_KEY` = *(Optional, for cloud media storage)*
   - `CLOUDINARY_API_SECRET` = *(Optional, for cloud media storage)*
5. Save the backend URL (for example, `https://vibehub-backend.onrender.com`) for Vercel configuration.

Supabase asymmetric signing keys are verified against the project's public JWKS endpoint and cached; no signing-key rotation or service-role key is needed. Keep `SUPABASE_URL` identical to the project URL configured on the frontend so the issuer claim matches.

---

## Phase 2: Deploy the Frontend (Vercel)

Now that your backend is alive and we know its URL, we can deploy the frontend.

1. Go to your **[Vercel Dashboard](https://vercel.com/dashboard)** and create a project, or update the existing VibeHub project.
2. Import your GitHub repository (`suhel-social-media`) if creating a new project.
3. Configure the project:
   - **Framework Preset**: `Vite`
   - **Root Directory**: `vibehub_frontend`
4. In **Environment Variables**, add:
   - `VITE_API_URL` = *(Paste the Render URL from Phase 1 here! Do NOT include a trailing slash. Example: `https://vibehub-backend-v2.onrender.com`)*
   - `VITE_SUPABASE_URL` = *(Your Supabase Project URL)*
   - `VITE_SUPABASE_ANON_KEY` = *(Your Supabase anon or publishable public key; never put the service-role key here.)*
5. Deploy or redeploy after saving environment variables.

Configure Google as an OAuth provider in Supabase Auth and include the Vercel production URL in Supabase's allowed redirect URLs. No Google or Supabase private key belongs in Vercel.

---

## Phase 3: Final Verification

1. Open the deployed Vercel site and sign in with email/password or Google.
2. Confirm profile, feed, stories, messages, notifications, and the realtime connection load.
3. If an existing native session stops working immediately after deployment, confirm that Render retained the same `JWT_SECRET`; do not rotate Supabase signing keys to resolve a backend configuration mismatch.
