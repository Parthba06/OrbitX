import { RoomRole } from "./room"

enum USER_CONNECTION_STATUS {
    OFFLINE = "offline",
    ONLINE = "online",
}

interface User {
    userId?: string
    username: string
    roomId: string
    roomCode?: string
    role?: RoomRole
}

interface RemoteUser extends User {
    status: USER_CONNECTION_STATUS
    cursorPosition: number
    typing: boolean
    currentFile: string
    socketId: string
    selectionStart?: number
    selectionEnd?: number
}

enum USER_STATUS {
    INITIAL = "initial",
    CONNECTING = "connecting",
    ATTEMPTING_JOIN = "attempting-join",
    WAITING_APPROVAL = "waiting-approval",
    ACCESS_REJECTED = "access-rejected",
    ACCESS_REVOKED = "access-revoked",
    ROOM_CLOSED = "room-closed",
    ROOM_DELETED = "room-deleted",
    JOINED = "joined",
    CONNECTION_FAILED = "connection-failed",
    DISCONNECTED = "disconnected",
}

export { USER_CONNECTION_STATUS, USER_STATUS, RemoteUser, User }
