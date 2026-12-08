# OrbitX Network & Security Configuration

## 1. Cross-Origin Cookies (Vercel <-> Render / Railway)
Because the frontend (`https://<app>.vercel.app`) and backend (`https://<api>.onrender.com`) live on different domains:
- Backend sets `app.set("trust proxy", 1)` so reverse-proxy TLS headers (`X-Forwarded-Proto`) are respected.
- Auth cookies (`ox_access_token`, `ox_refresh_token`) use:
  - `HttpOnly: true`
  - `Secure: true` (`COOKIE_SECURE=true`)
  - `SameSite: "none"` (`COOKIE_SAME_SITE=none`)
- Frontend (`backendApi.ts`) sends `withCredentials: true`, `Authorization: Bearer <token>`, and `X-CSRF-Token`.

## 2. CORS & WebSocket Origin Allowlist
- Set `CORS_ORIGIN` on the backend to the exact Vercel origin(s), comma-separated (no trailing slash):
  `CORS_ORIGIN=https://orbitx-app.vercel.app`
- Socket.IO validates `req.headers.origin` in `allowRequest` against `CORS_ORIGIN` and uses `transports: ["websocket", "polling"]` so connections upgrade cleanly to `wss://` across corporate proxies and mobile networks.

## 3. WebRTC Video Meet Across Different Networks
- Browser `getUserMedia` requires **HTTPS** (automatic on Vercel).
- Symmetric NATs (such as mobile hotspots) may block direct peer-to-peer UDP media unless a **TURN** relay is configured via `VITE_TURN_URL`, `VITE_TURN_USERNAME`, and `VITE_TURN_CREDENTIAL`.

## 4. Graceful Shutdown & Health Checks
- `GET /health` verifies live PostgreSQL/SQLite connectivity (`SELECT 1`) and returns `200` (`{"status":"ok","db":"postgres"}`) or `503` if degraded.
- On `SIGTERM` / `SIGINT`, `server.ts` closes Socket.IO, drains HTTP connections, and closes the PostgreSQL connection pool before exiting.
