# OrbitX Cloud Deployment Guide

## Prerequisites
- **Cloud PostgreSQL** database (Neon, Supabase, Render PostgreSQL, or Railway PostgreSQL)
- **Backend Host** with persistent WebSocket support (**Render** or **Railway**)
- **Frontend Host** (**Vercel**)
- **Dedicated Piston Service** (recommended for untrusted multi-language code execution in production)

---

## Step 1: Provision Cloud PostgreSQL
1. Create a PostgreSQL instance in Neon, Supabase, Render, or Railway.
2. Copy the connection string (`DATABASE_URL`), e.g.:
   `postgresql://user:password@db-host:5432/orbitx?sslmode=require`
3. Migrations (`001_initial_schema` and `002_room_documents`) run automatically on backend startup when `DATABASE_URL` is configured.

---

## Step 2: Deploy Backend to Render (or Railway)

### Option A: Render (via `render.yaml`)
1. Push this repository to GitHub.
2. In Render, choose **New + -> Blueprint** and select the repository (`render.yaml` is already included at the repo root).
3. Fill in the secret/sync variables:
   - `DATABASE_URL`: your Cloud PostgreSQL URL
   - `CORS_ORIGIN`: your Vercel URL (e.g., `https://orbitx-app.vercel.app`)
   - `PISTON_API_URL`: your Piston service URL (e.g., `https://piston.your-domain.com/api/v2`)
   - `PISTON_API_KEY`: optional secret if your Piston instance requires auth
4. Verify `GET https://<your-backend>.onrender.com/health` returns `200` with `{"status":"ok","db":"postgres"}`.

### Option B: Railway
1. Create a new Railway project from GitHub with Root Directory `server`.
2. Build Command: `npm ci && npm run build`
3. Start Command: `npm run start`
4. Add all environment variables from `ENVIRONMENT_SETUP.md`.
5. Expose port `3000` (or Railway's injected `PORT`).

---

## Step 3: Deploy Frontend to Vercel
1. In Vercel, import the GitHub repository and set **Root Directory** to `client`.
2. Framework Preset: **Vite** (`npm run build`, output directory `dist`).
3. Configure Environment Variables in Vercel:
   - `VITE_API_URL=https://<your-backend-domain>/api`
   - `VITE_SOCKET_URL=https://<your-backend-domain>`
   - `VITE_YJS_URL=wss://<your-backend-domain>`
   - `VITE_SOCKET_PATH=/socket.io`
4. Deploy and copy your Vercel origin (`https://<your-app>.vercel.app`).
5. Update `CORS_ORIGIN` on Render/Railway to match your exact Vercel URL (`https://<your-app>.vercel.app`).

---

## Step 4: Two-Network Verification Checklist (Phase 8)
Test with two completely separate internet connections (e.g., Pune Wi-Fi + Mumbai Mobile Hotspot):
1. **Admin (Parth)** signs in and creates a room (`OX-...`).
2. **Member (Akshat)** opens the room link/code from mobile hotspot and requests access.
3. **Admin (Parth)** approves Akshat from the Admin Dashboard; Akshat enters immediately without refreshing.
4. Both edit the same file and verify immediate bidirectional Yjs updates + remote cursors.
5. Both run code via `/api/execute` and verify output.
6. Admin removes/revokes Akshat; verify Akshat loses access immediately and cannot reconnect without approval.
7. Refresh browser and restart backend; verify persisted files, chat history, and Yjs documents restore from PostgreSQL.
