# OrbitX — Complete Project Documentation

**OrbitX** is a real-time collaborative web IDE built with React, TypeScript, Vite, Node.js, Express, Socket.IO, Yjs CRDTs, WebRTC, SQLite/PostgreSQL, and Google Gemini AI.

---

## 1. Tech Stack

### Frontend (`client/`)
- **Core:** React 18, TypeScript, Vite 6, React Router DOM 6, Tailwind CSS 3
- **Code Editor & Sync:** CodeMirror 6 (`@uiw/react-codemirror`, `codemirror`), `yjs`, `y-codemirror.next`, `y-protocols`, `lib0`
- **Real-Time & Networking:** `socket.io-client`, `axios`, WebRTC (`RTCPeerConnection`)
- **Whiteboard & UI:** `tldraw`, `react-split`, `react-markdown`, `react-syntax-highlighter`, `react-hot-toast`, `react-icons`, `vscode-icons-js`, `jszip`, `file-saver`

### Backend (`server/`)
- **Core:** Node.js, TypeScript, Express 4, HTTP Server (`http`)
- **Real-Time:** `socket.io`, `yjs`, `y-protocols`
- **Database:** Dual adapter supporting SQLite (`node:sqlite` for local/Wi-Fi dev) and PostgreSQL (`pg` for cloud production)
- **Security & Validation:** `bcryptjs`, `jsonwebtoken` (HS256), `helmet`, `cors`, `cookie-parser`, `express-rate-limit`, `zod`, `dotenv`

---

## 2. Project Directory Structure

```text
c:\orbitX\CodeSync-EDI\
├── render.yaml                         # Render deployment blueprint (Free web service)
├── DEPLOYMENT.md                       # Cloud deployment guide
├── ENVIRONMENT_SETUP.md                # Environment variable reference
├── PRODUCTION_ARCHITECTURE.md          # Cloud architecture documentation
├── NETWORK_CONFIGURATION.md            # CORS, WebSocket & network setup
├── PROJECT_DOCUMENTATION.md            # Complete project documentation (this file)
│
├── client/                             # React + Vite frontend
│   ├── .env                            # Client local env (VITE_SOCKET_PATH)
│   ├── package.json
│   └── src/
│       ├── App.tsx                     # Root routes (/, /editor/:roomId)
│       ├── main.tsx                    # React entry point
│       ├── config/env.ts               # Dynamic API / Socket / Yjs / ICE URL resolver
│       ├── api/
│       │   ├── backendApi.ts           # Axios client (JWT bearer, refresh rotation, CSRF)
│       │   ├── pistonApi.ts            # Legacy Piston helper
│       │   └── pollinationsApi.ts      # Legacy Pollinations helper
│       ├── context/
│       │   ├── AppProvider.tsx         # Context composition root
│       │   ├── AuthContext.tsx         # Login, register, logout, session refresh
│       │   ├── AppContext.tsx          # Room state, active users, drawing state
│       │   ├── SocketContext.tsx       # Authenticated Socket.IO connection & events
│       │   ├── FileContext.tsx         # File tree CRUD, Yjs integration, ZIP export
│       │   ├── ChatContext.tsx         # Room chat messages
│       │   ├── CopilotContext.tsx      # AI Copilot state (calls /api/copilot/generate)
│       │   ├── RunCodeContext.tsx      # Code execution state & console toggle
│       │   ├── SettingContext.tsx      # Theme, font, language preferences
│       │   └── ViewContext.tsx         # Sidebar view switching
│       ├── pages/
│       │   ├── HomePage.tsx            # Landing / Auth / Room Lobby page
│       │   └── EditorPage.tsx          # Collaborative IDE + Waiting Room gate
│       ├── components/
│       │   ├── forms/FormComponent.tsx         # Sign In / Create Account / Create & Join Room
│       │   ├── connection/
│       │   │   ├── WaitingRoomPage.tsx         # Pending admin approval screen
│       │   │   └── ConnectionStatusPage.tsx    # Reconnect / error status screen
│       │   ├── workspace/
│       │   │   ├── index.tsx                   # Main workspace layout
│       │   │   ├── IdeHeaderBar.tsx            # Top bar (Room ID, share link, save/run, Video Meet)
│       │   │   └── VideoMeetWidget.tsx         # Built-in WebRTC P2P video/audio call widget
│       │   ├── editor/
│       │   │   ├── EditorComponent.tsx         # Editor + Tabs + Output/Terminal split
│       │   │   ├── Editor.tsx                  # CodeMirror + Yjs CRDT binding + live cursors
│       │   │   ├── FileTab.tsx                 # Open file tabs
│       │   │   ├── OutputConsolePanel.tsx      # Bottom Output Console + Workspace Terminal tabs
│       │   │   ├── collaborativeHighlighting.ts# Remote cursor/selection styling
│       │   │   └── tooltip.ts                  # Remote user cursor label tooltips
│       │   ├── files/
│       │   │   ├── FileStructureView.tsx       # Folder/file explorer & context menu
│       │   │   └── RenameView.tsx              # File/folder rename input
│       │   ├── drawing/DrawingEditor.tsx       # Collaborative tldraw whiteboard
│       │   ├── chats/
│       │   │   ├── ChatInput.tsx               # Send chat messages
│       │   │   └── ChatList.tsx                # Room chat history list
│       │   └── sidebar/
│       │       ├── Sidebar.tsx                 # Left activity bar + drawer
│       │       ├── ActiveUsersPanel.tsx        # Real-time online/active users list
│       │       └── sidebar-views/
│       │           ├── FilesView.tsx
│       │           ├── ChatsView.tsx
│       │           ├── CopilotView.tsx         # AI code generator panel
│       │           ├── RunView.tsx             # Sidebar code runner
│       │           ├── UsersView.tsx           # Room participants view
│       │           ├── AdminDashboardView.tsx  # Approve/reject join requests, remove/revoke users, audit logs
│       │           └── SettingsView.tsx        # Editor theme, font size, language settings
│       └── services/
│           └── yjsSocketProvider.ts            # Client Yjs sync & awareness provider over Socket.IO
│
└── server/                             # Node.js + Express + Socket.IO + Yjs backend
    ├── .env                            # Server secrets & config (gitignored)
    ├── tsconfig.json                   # TypeScript config (rootDir: ./src, outDir: ./dist)
    ├── package.json
    ├── data/orbitx.db                  # Local SQLite database (auto-created, gitignored)
    ├── test/
    │   ├── yjs-convergence.test.ts
    │   ├── security-and-acceptance.test.ts
    │   └── collaboration-3-sessions.test.ts
    └── src/
        ├── server.ts                   # Entry point, HTTP/Socket startup & graceful shutdown
        ├── app.ts                      # Express app, middleware, API routes & /health
        ├── config/env.ts               # Zod-validated environment configuration
        ├── db/
        │   ├── database.ts             # Unified SQLite / PostgreSQL adapter & transactions
        │   └── migrations.ts           # Schema migrations (001_initial_schema, 002_room_documents)
        ├── middleware/
        │   ├── authMiddleware.ts       # JWT extraction & verification (requireAuth)
        │   └── security.ts             # Helmet headers, CORS allowlist, CSRF cookie check, rate limiters
        ├── routes/
        │   ├── authRoutes.ts           # /api/auth/* endpoints
        │   ├── roomRoutes.ts           # /api/rooms/* & admin/member/invitation endpoints
        │   ├── executeRoutes.ts        # /api/runtimes & /api/execute
        │   ├── copilotRoutes.ts        # /api/copilot/generate (Gemini API proxy)
        │   └── terminalRoutes.ts       # /api/terminal/exec (sandboxed workspace terminal)
        ├── services/
        │   ├── authService.ts          # Password hashing, JWT/refresh rotation, lockout, password reset
        │   ├── roomService.ts          # Room CRUD, join requests, invitations, chat, file tree & Yjs DB persistence
        │   ├── rbacService.ts          # Role-Based Access Control (ADMIN, MODERATOR, MEMBER)
        │   ├── auditService.ts         # Persistent security & room audit logs
        │   └── codeRunnerService.ts    # Multi-language compilation & execution runner
        ├── realtime/
        │   └── socketServer.ts         # Socket.IO hub, Yjs CRDT sync, Awareness, WebRTC signaling, File/Chat sync
        └── types/
            ├── socket.ts               # All SocketEvent enum definitions
            ├── user.ts
            └── node-sqlite.d.ts
```

---

## 3. Database Schema (`server/src/db/migrations.ts`)

Both **SQLite** and **PostgreSQL** use identical schemas managed by `schema_migrations`:

1. `users` — User accounts (`id`, `username`, `email`, `password_hash`, `email_verified`, `failed_login_attempts`, `locked_until`, timestamps)
2. `refresh_tokens` — Rotating refresh token records with token family tracking and revocation
3. `revoked_access_tokens` — JTI blacklist for immediate access token invalidation on logout
4. `password_reset_tokens` — Expiring hashed password reset tokens
5. `rooms` — Persistent rooms (`id`, `room_code`, `name`, `owner_id`, `status`, `allow_join_requests`, `file_structure_json`, `drawing_data_json`)
6. `room_members` — Room membership & RBAC roles (`ADMIN`, `MODERATOR`, `MEMBER`) and status (`ACTIVE`, `REMOVED`, `REVOKED`)
7. `join_requests` — Pending, approved, rejected, or revoked room access requests
8. `room_invitations` — Signed/scoped room invite tokens
9. `chat_messages` — Persistent per-room chat history
10. `notifications` — Per-user room notifications
11. `audit_logs` — Security, auth, and room moderation audit trail
12. `room_documents` — Binary Yjs CRDT document state (`yjs_state`) per `(room_id, file_id)`

---

## 4. REST API Endpoints (`server/src/routes/`)

### Authentication (`/api/auth`)
- `GET /api/auth/csrf` — Issues `ox_csrf_token` cookie and returns `{ csrfToken }`
- `POST /api/auth/register` — Creates user account, sets auth cookies, returns tokens
- `POST /api/auth/login` — Authenticates by username/email + password (with lockout protection)
- `POST /api/auth/refresh` — Rotates refresh token and issues new access token
- `POST /api/auth/logout` — Revokes access JTI & refresh token, clears cookies
- `GET /api/auth/me` — Returns current authenticated user
- `POST /api/auth/forgot-password` / `POST /api/auth/reset-password` — Password reset flow

### Rooms & Access Control (`/api/rooms`)
- Room listing, creation, lookup by `roomCode`
- Join request creation, admin approval, rejection, and revocation
- Member listing, role updates, removal, and immediate socket kick
- Room lifecycle (close, reopen, delete) and audit log retrieval

### Code Execution (`/api`)
- `GET /api/runtimes` — Lists available execution runtimes
- `POST /api/execute` — Executes submitted code with `stdin` (`executeLimiter` + `requireAuth`)

### Workspace Terminal (`/api`)
- `POST /api/terminal/exec` — Runs sandboxed workspace commands (`help`, `ls`, `dir`, `pwd`, `cat`, `echo`, and allowlisted runtimes `node`, `python`, `py`, `javac`, `java`, `gcc`, `g++`, `tsc`, `go`, `rustc`, `php`, `ruby`) inside an isolated temp directory populated with the room's persisted files. Blocks shell chaining (`;`, `&`, `|`, `` ` ``, `$`, `>`, `<`) and `..` path traversal.

### AI Copilot (`/api`)
- `POST /api/copilot/generate` — Authenticated, rate-limited proxy (`20 req/min`) to Google Gemini (`gemini-3.5-flash-lite` by default) using `GEMINI_API_KEY` stored safely on the backend.

### Health Check
- `GET /health` — Verifies database connectivity and returns `{ status, db, uptimeSeconds }`.

---

## 5. Real-Time Events (`SocketEvent` in `socket.ts`)

- **Room & Handshake:** `join-request`, `join-accepted`, `join-pending`, `room-state-sync`
- **Access Control & Lifecycle:** `room-created`, `room-updated`, `room-closed`, `room-reopened`, `room-deleted`, `join-request-created`, `join-request-approved`, `join-request-rejected`, `join-request-revoked`
- **Presence & Members:** `member-joined`, `member-left`, `member-removed`, `member-role-updated`, `user-joined`, `user-disconnected`, `user-online`, `user-offline`, `active-users-updated`
- **Yjs CRDT & Document Persistence:** `yjs-sync-request`, `yjs-sync-response`, `yjs-update`, `yjs-awareness-update`, `document-updated`, `save-document`, `document-saved`
- **Files & Folders:** `sync-file-structure`, `directory-created`, `directory-updated`, `directory-renamed`, `directory-deleted`, `file-created`, `file-updated`, `file-renamed`, `file-deleted`
- **Chat & Whiteboard:** `send-message`, `new-message`, `message-deleted`, `request-drawing`, `sync-drawing`, `drawing-update`
- **WebRTC Video Meet Signaling:** `video-join`, `video-leave`, `video-offer`, `video-answer`, `video-ice-candidate`, `video-media-state`

---

## 6. How Conflict-Free Editing & Persistence Work

1. **Yjs CRDT Merging:** Every keystroke generates a binary Yjs delta (`yjs-update`) stamped with a unique `(clientID, clock)`. The server merges it into the room's authoritative `Y.Doc` via `Y.applyUpdate` and broadcasts only the delta—preventing last-writer-wins overwrites.
2. **Authoritative Save:** `save-document` encodes the merged `Y.Doc` (`Y.encodeStateAsUpdate(doc)`) and saves both the binary CRDT state (`room_documents`) and the text file tree (`rooms.file_structure_json`) in the database without broadcasting overwrites.
3. **Separate Awareness Channel:** Live cursors and selections travel on `yjs-awareness-update` separately from file content writes.
4. **Reload Recovery:** Refreshing restores the user session via refresh token and reloads persisted files and `Y.Doc` state from the database.

---

## 7. Security Architecture

- **Password & Token Security:** `bcryptjs` hashing, HS256 JWT access tokens (`15m`), rotating refresh tokens (`7d`), `HttpOnly` cookies, and JTI revocation on logout.
- **CSRF Protection:** Double-submit CSRF cookie (`ox_csrf_token`) + `X-CSRF-Token` header on state-changing requests.
- **Account Lockout & Rate Limiting:** Locks accounts after 5 failed login attempts (15 min) and enforces separate rate limits for auth, general API, code execution, and Copilot endpoints.
- **Backend RBAC & Immediate Kick:** Room permissions (`ADMIN`, `MODERATOR`, `MEMBER`) are enforced on both REST APIs and every Socket.IO event; removing/revoking a member immediately disconnects their sockets.
- **Secret Isolation:** `GEMINI_API_KEY`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `DATABASE_URL` live strictly in server environment variables (`server/.env`) and are never exposed to the client.

---

## 8. Environment Variables

### Server (`server/.env`)
- `PORT` (default `3000`)
- `HOST` (default `0.0.0.0`)
- `CORS_ORIGIN` (comma-separated origins, e.g., `http://localhost:5173,http://192.168.1.8:5173`)
- `SOCKET_PATH` (default `/socket.io`)
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (32+ chars)
- `DB_PATH` (default `./data/orbitx.db` for local SQLite)
- `DATABASE_URL`, `PG_SSL` (set for cloud PostgreSQL)
- `COOKIE_SECURE`, `COOKIE_SAME_SITE`
- `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-3.5-flash-lite`)
- `PISTON_API_URL`, `PISTON_API_KEY` (optional external Piston runner)

### Client (`client/.env`)
- `VITE_SOCKET_PATH` (default `/socket.io`)
- `VITE_API_URL`, `VITE_SOCKET_URL`, `VITE_YJS_URL` (optional; omitted in local Wi-Fi mode so the client auto-detects `localhost:3000` or LAN IP `:3000`)
- `VITE_TURN_URL`, `VITE_TURN_USERNAME`, `VITE_TURN_CREDENTIAL` (optional WebRTC TURN relay)

---

## 9. Running & Testing Locally

### Start Backend (`server/`)
```bash
cd server
npm install
npm run dev
```

### Start Frontend (`client/`)
```bash
cd client
npm install
npm run dev
```
- Local browser: `http://localhost:5173/`
- Second device on same Wi-Fi: `http://<HOST_LAN_IP>:5173/` (e.g., `http://192.168.1.8:5173/`)

### Build & Tests
```bash
# Server build & automated tests
cd server
npm run build
npm test

# Client typecheck & production build
cd client
npm run build
```
