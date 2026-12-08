# OrbitX Production Architecture

## Overview
OrbitX uses a split cloud architecture separating static edge delivery, persistent stateful WebSocket coordination, relational database storage, and isolated code execution:

```text
[Browser Client (Pune / Mumbai / Anywhere)]
   │
   ├── HTTPS (Static SPA) ──────────► Vercel (React + Vite + CodeMirror 6 + Yjs)
   │
   ├── HTTPS REST (/api/*) ─────────► Render / Railway (Express + Auth + RBAC)
   │                                       │
   ├── WSS (/socket.io) ────────────►      ├── Socket.IO + Yjs Document Engine
   │                                       │     (room:<roomId>:file:<fileId>)
   │                                       │
   │                                       ├── PostgreSQL (Users, Rooms, Members,
   │                                       │     Join Requests, Files, Yjs State,
   │                                       │     Chat, Notifications, Audit Logs)
   │                                       │
   │                                       └── Piston Service (Isolated Sandboxed
   │                                             Code Execution)
   │
   └── WebRTC (STUN/TURN) ──────────► Peer-to-Peer Video Meet (signaled via WSS)
```

## Key Architectural Guarantees
1. **Persistent WebSocket Server:** Socket.IO and Yjs run inside a long-lived Node.js 22 process (`server/src/server.ts`), never as stateless serverless functions.
2. **Authoritative Database State:** PostgreSQL (`DATABASE_URL`) stores users, refresh token families, rooms, RBAC memberships, join requests, invitations, chat messages, audit logs, workspace file trees, and binary Yjs `yjs_state` snapshots (`room_documents`).
3. **Zero-Trust Real-Time Authorization:** Every Socket.IO connection verifies JWT/cookie authentication in `io.use`, and every Yjs sync, update, awareness, chat, file, and WebRTC signaling frame independently checks active room membership and RBAC permissions.
4. **Separated Code Execution:** `/api/execute` requires authentication + `execute_code` room permission + rate limiting (`30/min`), and delegates execution to `PISTON_API_URL` when configured.
