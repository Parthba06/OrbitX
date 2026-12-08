import { Socket } from "socket.io"

type SocketId = string

enum SocketEvent {
	// Legacy + Room Handshake
	JOIN_REQUEST = "join-request",
	JOIN_ACCEPTED = "join-accepted",
	JOIN_PENDING = "join-pending",
	ROOM_STATE_SYNC = "room-state-sync",

	// Room lifecycle
	ROOM_CREATED = "room-created",
	ROOM_UPDATED = "room-updated",
	ROOM_CLOSED = "room-closed",
	ROOM_REOPENED = "room-reopened",
	ROOM_DELETED = "room-deleted",

	// Access control
	JOIN_REQUEST_CREATED = "join-request-created",
	JOIN_REQUEST_APPROVED = "join-request-approved",
	JOIN_REQUEST_REJECTED = "join-request-rejected",
	JOIN_REQUEST_REVOKED = "join-request-revoked",

	// Members
	MEMBER_JOINED = "member-joined",
	MEMBER_LEFT = "member-left",
	MEMBER_REMOVED = "member-removed",
	MEMBER_ROLE_UPDATED = "member-role-updated",
	USER_JOINED = "user-joined",
	USER_DISCONNECTED = "user-disconnected",

	// Presence
	USER_OFFLINE = "user-offline",
	USER_ONLINE = "user-online",
	ACTIVE_USERS_UPDATED = "active-users-updated",

	// Files & directories
	SYNC_FILE_STRUCTURE = "sync-file-structure",
	DIRECTORY_CREATED = "directory-created",
	DIRECTORY_UPDATED = "directory-updated",
	DIRECTORY_RENAMED = "directory-renamed",
	DIRECTORY_DELETED = "directory-deleted",
	FILE_CREATED = "file-created",
	FILE_UPDATED = "file-updated",
	FILE_RENAMED = "file-renamed",
	FILE_DELETED = "file-deleted",

	// Chat
	SEND_MESSAGE = "send-message",
	NEW_MESSAGE = "new-message",
	MESSAGE_DELETED = "message-deleted",

	// Collaboration & Cursors
	DOCUMENT_UPDATED = "document-updated",
	SAVE_DOCUMENT = "save-document",
	DOCUMENT_SAVED = "document-saved",
	CURSOR_UPDATED = "cursor-updated",
	TYPING_START = "typing-start",
	TYPING_PAUSE = "typing-pause",
	CURSOR_MOVE = "cursor-move",
	USERNAME_EXISTS = "username-exists",
	REQUEST_DRAWING = "request-drawing",
	SYNC_DRAWING = "sync-drawing",
	DRAWING_UPDATE = "drawing-update",

	// Yjs CRDT
	YJS_SYNC_REQUEST = "yjs-sync-request",
	YJS_SYNC_RESPONSE = "yjs-sync-response",
	YJS_UPDATE = "yjs-update",
	YJS_AWARENESS_UPDATE = "yjs-awareness-update",

	// Notifications & Errors
	NOTIFICATION = "notification",
	AUTHORIZATION_ERROR = "authorization-error",

	// WebRTC Video Meet Signaling
	VIDEO_JOIN = "video-join",
	VIDEO_LEAVE = "video-leave",
	VIDEO_OFFER = "video-offer",
	VIDEO_ANSWER = "video-answer",
	VIDEO_ICE_CANDIDATE = "video-ice-candidate",
	VIDEO_MEDIA_STATE = "video-media-state",
}

interface SocketContext {
	socket: Socket
}

export { SocketEvent, SocketContext, SocketId }
