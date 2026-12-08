# OrbitX Environment Setup Reference

## Frontend (`client` — Vercel)

| Variable | Required | Example (Production) | Purpose |
|---|---|---|---|
| `VITE_API_URL` | Yes | `https://orbitx-api.onrender.com/api` | Base URL for REST API (`/auth`, `/rooms`, `/execute`) |
| `VITE_SOCKET_URL` | Yes | `https://orbitx-api.onrender.com` | Socket.IO server origin |
| `VITE_YJS_URL` | Yes | `wss://orbitx-api.onrender.com` | Yjs WebSocket/Socket.IO transport URL |
| `VITE_SOCKET_PATH` | No | `/socket.io` | Socket.IO handshake path (default `/socket.io`) |
| `VITE_TURN_URL` | No | `turn:turn.example.com:3478` | Optional WebRTC TURN relay for strict NATs |
| `VITE_TURN_USERNAME` | No | `orbitx` | TURN username |
| `VITE_TURN_CREDENTIAL` | No | `<secret>` | TURN credential |

---

## Backend (`server` — Render / Railway)

| Variable | Required | Example (Production) | Purpose |
|---|---|---|---|
| `NODE_ENV` | Yes | `production` | Enables production logging, strict secrets, and `SameSite=None` cookies |
| `PORT` | Yes | `3000` | HTTP/WebSocket listening port |
| `HOST` | No | `0.0.0.0` | Network interface binding |
| `CORS_ORIGIN` | Yes | `https://orbitx-app.vercel.app` | Comma-separated allowed browser origins |
| `SOCKET_PATH` | No | `/socket.io` | Socket.IO mount path |
| `JWT_ACCESS_SECRET` | Yes | `<64-char random hex>` | HS256 signing key for 15-min access tokens |
| `JWT_REFRESH_SECRET` | Yes | `<64-char random hex>` | Refresh token signing secret |
| `DATABASE_URL` | Yes (Cloud) | `postgresql://user:pass@host:5432/orbitx?sslmode=require` | Cloud PostgreSQL connection string (falls back to SQLite if unset) |
| `PG_SSL` | No | `true` | Enables TLS for PostgreSQL connections |
| `COOKIE_SECURE` | Yes (Prod) | `true` | Sets `Secure` flag on `HttpOnly` auth cookies |
| `COOKIE_SAME_SITE` | Yes (Prod) | `none` | Required (`none`) for cross-site Vercel <-> Render/Railway cookies |
| `PISTON_API_URL` | Recommended | `https://piston.your-domain.com/api/v2` | Dedicated external Piston execution service |
| `PISTON_API_KEY` | No | `<secret>` | Bearer token sent server-to-server to Piston (never exposed to client) |
| `ACCESS_TOKEN_TTL` | No | `15m` | Access JWT lifetime |
| `REFRESH_TOKEN_TTL_DAYS` | No | `7` | Refresh token lifetime in days |
