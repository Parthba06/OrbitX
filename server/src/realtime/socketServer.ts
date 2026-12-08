import { Server as HttpServer } from "http"
import { Server, Socket } from "socket.io"
import * as Y from "yjs"
import {
	applyAwarenessUpdate,
	Awareness,
	encodeAwarenessUpdate,
	removeAwarenessStates,
} from "y-protocols/awareness"
import { env } from "../config/env"
import { getAllowedOrigins, ACCESS_COOKIE_NAME } from "../middleware/security"
import { PublicUser, verifyAccessToken } from "../services/authService"
import {
	AuthorizationError,
	AuthorizedRoomMembership,
	requireActiveRoomAccess,
	RoomPermission,
} from "../services/rbacService"
import {
	createJoinRequest,
	deleteRoomYjsState,
	FileSystemItem,
	getRoomByCodeOrId,
	getRoomChatHistory,
	getRoomDrawingSnapshot,
	getRoomFileStructure,
	getRoomMembers,
	loadRoomYjsState,
	saveChatMessage,
	saveRoomDrawingSnapshot,
	saveRoomFileStructure,
	saveRoomYjsState,
	validateSafeName,
} from "../services/roomService"
import { SocketEvent } from "../types/socket"
import { USER_CONNECTION_STATUS, User } from "../types/user"

interface AuthenticatedSocket extends Socket {
	data: {
		user?: PublicUser & { jti: string; expIso: string }
		activeRoomId?: string
		activeRoomCode?: string
	}
}

export interface RoomRealtimeHub {
	io: Server
	emitToUser: (userId: string, event: string, payload: unknown) => void
	emitToRoom: (roomId: string, event: string, payload: unknown) => void
	evictUserFromRoom: (
		roomId: string,
		userId: string,
		event: string,
		payload: unknown,
	) => void
	closeRoomRealtime: (roomId: string, event: string, payload: unknown) => void
	broadcastActiveUsers: (roomId: string) => void
	destroyRoomYjs: (roomId: string) => void
}

const yjsDocuments = new Map<string, Y.Doc>()
const yjsAwareness = new Map<string, Awareness>()
const socketAwarenessClients = new Map<string, Map<string, number>>()
const activeSocketUsers = new Map<string, User>()

export function roomChannel(roomId: string): string {
	return `room:${roomId}`
}

export function userChannel(userId: string): string {
	return `user:${userId}`
}

function parseCookies(cookieHeader?: string): Record<string, string> {
	const result: Record<string, string> = {}
	if (!cookieHeader) return result
	for (const part of cookieHeader.split(";")) {
		const idx = part.indexOf("=")
		if (idx <= 0) continue
		const key = part.slice(0, idx).trim()
		const val = part.slice(idx + 1).trim()
		try {
			result[key] = decodeURIComponent(val)
		} catch {
			result[key] = val
		}
	}
	return result
}

export function buildDocumentId(roomId: string, fileId: string): string {
	return `room:${roomId}:file:${fileId}`
}

function parseDocumentId(
	documentId: string,
): { roomId: string; fileId: string } | null {
	const match = documentId.match(/^room:([^:]+):file:(.+)$/)
	if (!match) return null
	return { roomId: match[1], fileId: match[2] }
}

export function clearYjsMemoryForTest(): void {
	for (const awareness of yjsAwareness.values()) awareness.destroy()
	for (const doc of yjsDocuments.values()) doc.destroy()
	yjsAwareness.clear()
	yjsDocuments.clear()
	socketAwarenessClients.clear()
}

async function getYjsDocument(roomId: string, fileId: string): Promise<Y.Doc> {
	const documentId = buildDocumentId(roomId, fileId)
	let doc = yjsDocuments.get(documentId)
	if (!doc) {
		doc = new Y.Doc()
		const persistedState = await loadRoomYjsState(documentId)
		if (persistedState && persistedState.length > 0) {
			Y.applyUpdate(doc, persistedState, "db-restore")
		}
		yjsDocuments.set(documentId, doc)
	}
	return doc
}

async function getYjsAwareness(
	roomId: string,
	fileId: string,
): Promise<Awareness> {
	const documentId = buildDocumentId(roomId, fileId)
	let awareness = yjsAwareness.get(documentId)
	if (!awareness) {
		const doc = await getYjsDocument(roomId, fileId)
		awareness = new Awareness(doc)
		awareness.setLocalState(null)
		yjsAwareness.set(documentId, awareness)
	}
	return awareness
}

async function seedYjsFile(
	roomId: string,
	fileId: string,
	content: string,
): Promise<Y.Doc> {
	const doc = await getYjsDocument(roomId, fileId)
	const text = doc.getText("content")
	if (text.length === 0 && content.length > 0) {
		doc.transact(() => text.insert(0, content), "file-structure")
	}
	return doc
}

async function seedFileTree(roomId: string, item: FileSystemItem): Promise<void> {
	if (item.type === "file" && typeof item.content === "string") {
		await seedYjsFile(roomId, item.id, item.content)
	}
	if (Array.isArray(item.children)) {
		for (const child of item.children) {
			await seedFileTree(roomId, child)
		}
	}
}

async function destroyFileYjs(roomId: string, fileId: string): Promise<void> {
	const documentId = buildDocumentId(roomId, fileId)
	const awareness = yjsAwareness.get(documentId)
	if (awareness) {
		awareness.destroy()
		yjsAwareness.delete(documentId)
	}
	const doc = yjsDocuments.get(documentId)
	if (doc) {
		doc.destroy()
		yjsDocuments.delete(documentId)
	}
	await deleteRoomYjsState(documentId)
}

function destroyAllRoomYjs(roomId: string): void {
	const prefix = `room:${roomId}:file:`
	for (const [docId, awareness] of yjsAwareness.entries()) {
		if (docId.startsWith(prefix)) {
			awareness.destroy()
			yjsAwareness.delete(docId)
		}
	}
	for (const [docId, doc] of yjsDocuments.entries()) {
		if (docId.startsWith(prefix)) {
			doc.destroy()
			yjsDocuments.delete(docId)
		}
	}
}

function isNonEmptyString(value: unknown, maxLength = 256): value is string {
	return (
		typeof value === "string" &&
		value.trim().length > 0 &&
		value.length <= maxLength
	)
}

function isString(value: unknown, maxLength = 5_000_000): value is string {
	return typeof value === "string" && value.length <= maxLength
}

function isValidNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function validateFileSystemTree(
	value: unknown,
	depth = 0,
	counter = { nodes: 0 },
): value is FileSystemItem {
	if (depth > 20 || counter.nodes > 2000) return false
	if (!value || typeof value !== "object") return false
	const item = value as Record<string, unknown>
	if (!isNonEmptyString(item.id, 128) || !isNonEmptyString(item.name, 255)) {
		return false
	}
	if (item.type !== "file" && item.type !== "directory") return false
	try {
		validateSafeName(String(item.name))
	} catch {
		return false
	}
	counter.nodes += 1
	if (item.content !== undefined && !isString(item.content)) return false
	if (item.children !== undefined) {
		if (!Array.isArray(item.children)) return false
		for (const child of item.children) {
			if (!validateFileSystemTree(child, depth + 1, counter)) return false
		}
	}
	return true
}

function addDirectoryChild(
	root: FileSystemItem,
	parentDirId: string,
	newItem: FileSystemItem,
): FileSystemItem {
	if (root.id === parentDirId && root.type === "directory") {
		const children = root.children ? [...root.children] : []
		if (!children.some((c) => c.id === newItem.id)) {
			children.push(newItem)
		}
		return { ...root, isOpen: true, children }
	}
	if (root.children) {
		return {
			...root,
			children: root.children.map((c) =>
				addDirectoryChild(c, parentDirId, newItem),
			),
		}
	}
	return root
}

function updateDirectoryChildren(
	root: FileSystemItem,
	dirId: string,
	children: FileSystemItem[],
): FileSystemItem {
	if (root.id === dirId && root.type === "directory") {
		return { ...root, children }
	}
	if (root.children) {
		return {
			...root,
			children: root.children.map((c) =>
				updateDirectoryChildren(c, dirId, children),
			),
		}
	}
	return root
}

function renameTreeItem(
	root: FileSystemItem,
	itemId: string,
	itemType: "file" | "directory",
	newName: string,
): FileSystemItem {
	if (root.id === itemId && root.type === itemType) {
		return { ...root, name: newName }
	}
	if (root.children) {
		return {
			...root,
			children: root.children.map((c) =>
				renameTreeItem(c, itemId, itemType, newName),
			),
		}
	}
	return root
}

function deleteTreeItem(
	root: FileSystemItem,
	itemId: string,
	itemType: "file" | "directory",
): FileSystemItem {
	if (!root.children) return root
	const nextChildren: FileSystemItem[] = []
	for (const child of root.children) {
		if (child.id === itemId && child.type === itemType) {
			continue
		}
		nextChildren.push(deleteTreeItem(child, itemId, itemType))
	}
	return { ...root, children: nextChildren }
}

function updateFileContentInTree(
	root: FileSystemItem,
	fileId: string,
	content: string,
): FileSystemItem {
	if (root.id === fileId && root.type === "file") {
		return { ...root, content }
	}
	if (root.children) {
		return {
			...root,
			children: root.children.map((c) =>
				updateFileContentInTree(c, fileId, content),
			),
		}
	}
	return root
}

export function createSocketServer(httpServer: HttpServer): RoomRealtimeHub {
	const allowedOrigins = getAllowedOrigins()
	const io = new Server(httpServer, {
		cors: {
			origin: allowedOrigins,
			credentials: true,
		},
		allowRequest: (req, callback) => {
			const origin = req.headers.origin
			if (!origin || allowedOrigins.includes(origin) || env.NODE_ENV === "test") {
				callback(null, true)
				return
			}
			callback("Origin not allowed", false)
		},
		transports: ["websocket", "polling"],
		path: env.SOCKET_PATH,
		maxHttpBufferSize: 5e6,
		pingTimeout: 60000,
	})

	const socketBuckets = new Map<string, { count: number; resetAt: number }>()

	function allowSocketEvent(socketId: string, maxPerWindow = 200): boolean {
		const now = Date.now()
		const bucket = socketBuckets.get(socketId)
		if (!bucket || now > bucket.resetAt) {
			socketBuckets.set(socketId, { count: 1, resetAt: now + 10_000 })
			return true
		}
		if (bucket.count >= maxPerWindow) {
			return false
		}
		bucket.count += 1
		return true
	}

	function getActiveUsersInRoom(roomId: string): User[] {
		const users: User[] = []
		for (const u of activeSocketUsers.values()) {
			if (u.roomId === roomId) {
				users.push(u)
			}
		}
		return users
	}

	function removeSocketAwareness(socketId: string) {
		const documents = socketAwarenessClients.get(socketId)
		if (!documents) return
		for (const [documentId, clientId] of documents) {
			const awareness = yjsAwareness.get(documentId)
			if (awareness) {
				removeAwarenessStates(awareness, [clientId], "socket-disconnect")
				const update = encodeAwarenessUpdate(awareness, [clientId])
				const parsed = parseDocumentId(documentId)
				if (!parsed) continue
				io.to(roomChannel(parsed.roomId)).emit(
					SocketEvent.YJS_AWARENESS_UPDATE,
					{
						fileId: parsed.fileId,
						update: Array.from(update),
					},
				)
			}
		}
		socketAwarenessClients.delete(socketId)
	}

	function broadcastActiveUsers(roomId: string) {
		const activeUsers = getActiveUsersInRoom(roomId)
		io.to(roomChannel(roomId)).emit(SocketEvent.ACTIVE_USERS_UPDATED, {
			users: activeUsers,
		})
	}

	function leaveActiveRoom(socket: AuthenticatedSocket, notifyLeft = true) {
		const active = activeSocketUsers.get(socket.id)
		if (!active) return
		activeSocketUsers.delete(socket.id)
		socket.data.activeRoomId = undefined
		socket.data.activeRoomCode = undefined
		socket.leave(roomChannel(active.roomId))
		removeSocketAwareness(socket.id)
		socket.broadcast.to(roomChannel(active.roomId)).emit(
			SocketEvent.VIDEO_LEAVE,
			{ socketId: socket.id },
		)

		if (notifyLeft) {
			socket.broadcast.to(roomChannel(active.roomId)).emit(
				SocketEvent.MEMBER_LEFT,
				{ user: active },
			)
			socket.broadcast.to(roomChannel(active.roomId)).emit(
				SocketEvent.USER_DISCONNECTED,
				{ user: active },
			)
		}
		broadcastActiveUsers(active.roomId)
	}

	function evictUserFromRoom(
		roomId: string,
		targetUserId: string,
		event: string,
		payload: unknown,
	) {
		for (const [sid, active] of activeSocketUsers.entries()) {
			if (active.roomId === roomId && active.userId === targetUserId) {
				const targetSocket = io.sockets.sockets.get(sid) as
					| AuthenticatedSocket
					| undefined
				if (targetSocket) {
					targetSocket.emit(event, payload)
					targetSocket.leave(roomChannel(roomId))
					targetSocket.data.activeRoomId = undefined
					targetSocket.data.activeRoomCode = undefined
				}
				activeSocketUsers.delete(sid)
				removeSocketAwareness(sid)
			}
		}
		io.to(userChannel(targetUserId)).emit(event, payload)
		broadcastActiveUsers(roomId)
	}

	function closeRoomRealtime(roomId: string, event: string, payload: unknown) {
		const keepAdmin = event === SocketEvent.ROOM_CLOSED
		for (const [sid, active] of activeSocketUsers.entries()) {
			if (active.roomId !== roomId) continue
			if (keepAdmin && active.role === "ADMIN") continue
			const targetSocket = io.sockets.sockets.get(sid) as
				| AuthenticatedSocket
				| undefined
			if (targetSocket) {
				targetSocket.emit(event, payload)
				targetSocket.leave(roomChannel(roomId))
				targetSocket.data.activeRoomId = undefined
				targetSocket.data.activeRoomCode = undefined
			}
			activeSocketUsers.delete(sid)
			removeSocketAwareness(sid)
		}
		if (event === SocketEvent.ROOM_DELETED) {
			destroyAllRoomYjs(roomId)
		} else {
			broadcastActiveUsers(roomId)
		}
	}

	async function authorizeSocketRoom(
		socket: AuthenticatedSocket,
		permission?: RoomPermission,
		roomIdOverride?: string,
	): Promise<AuthorizedRoomMembership | null> {
		const authUser = socket.data.user
		if (!authUser) {
			socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
				code: "UNAUTHORIZED",
				error: "Authentication required",
			})
			return null
		}

		const targetRoomId = roomIdOverride || socket.data.activeRoomId
		if (!targetRoomId) {
			socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
				code: "NOT_IN_ROOM",
				error: "You are not joined to an active room",
			})
			return null
		}

		if (
			socket.data.activeRoomId &&
			roomIdOverride &&
			socket.data.activeRoomId !== roomIdOverride
		) {
			const requestedRoom = await getRoomByCodeOrId(roomIdOverride)
			if (!requestedRoom || requestedRoom.id !== socket.data.activeRoomId) {
				socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
					code: "CROSS_ROOM_DENIED",
					error: "Cross-room access denied",
				})
				return null
			}
		}

		try {
			return await requireActiveRoomAccess(targetRoomId, authUser.id, permission)
		} catch (error) {
			const authErr =
				error instanceof AuthorizationError
					? error
					: new AuthorizationError("Forbidden", 403, "FORBIDDEN")

			socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
				code: authErr.code,
				error: authErr.message,
			})

			if (
				authErr.code === "ACCESS_REVOKED" ||
				authErr.code === "ACCESS_REMOVED" ||
				authErr.code === "ROOM_CLOSED" ||
				authErr.code === "ROOM_DELETED" ||
				authErr.code === "ACCESS_DENIED"
			) {
				leaveActiveRoom(socket, false)
			}
			return null
		}
	}

	// Mandatory authentication middleware for every Socket.IO connection
	io.use(async (socket: AuthenticatedSocket, next) => {
		try {
			const authToken =
				typeof socket.handshake.auth?.token === "string"
					? socket.handshake.auth.token
					: undefined
			const cookies = parseCookies(socket.handshake.headers.cookie)
			const cookieToken = cookies[ACCESS_COOKIE_NAME]
			const token = authToken || cookieToken

			if (!token) {
				next(new Error("UNAUTHORIZED"))
				return
			}

			const verified = await verifyAccessToken(token)
			socket.data.user = verified
			next()
		} catch {
			next(new Error("UNAUTHORIZED"))
		}
	})

	io.on("connection", (rawSocket) => {
		const socket = rawSocket as AuthenticatedSocket
		const authUser = socket.data.user!
		socket.join(userChannel(authUser.id))

		socket.on(SocketEvent.JOIN_REQUEST, async (payload) => {
			if (!allowSocketEvent(socket.id, 30)) return
			if (!payload || typeof payload !== "object") return
			const rawRoomId = (payload as Record<string, unknown>).roomId
			const inviteToken = (payload as Record<string, unknown>).inviteToken
			if (!isNonEmptyString(rawRoomId, 128)) return

			const room = await getRoomByCodeOrId(rawRoomId)
			if (!room || room.status === "DELETED") {
				socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
					code: "ROOM_NOT_FOUND",
					error: "Invalid room ID",
				})
				return
			}

			if (room.status === "CLOSED") {
				socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
					code: "ROOM_CLOSED",
					error: "This room is currently closed",
				})
				return
			}

			// Check if user already has an active approved membership
			try {
				const membership = await requireActiveRoomAccess(
					room.id,
					authUser.id,
					"view_room",
				)

				// Leave any previous room this socket was attached to
				if (
					socket.data.activeRoomId &&
					socket.data.activeRoomId !== membership.roomId
				) {
					leaveActiveRoom(socket)
				}

				const userState: User = {
					userId: authUser.id,
					username: authUser.username,
					roomId: membership.roomId,
					roomCode: membership.roomCode,
					role: membership.role,
					status: USER_CONNECTION_STATUS.ONLINE,
					cursorPosition: 0,
					typing: false,
					socketId: socket.id,
					currentFile: null,
				}

				activeSocketUsers.set(socket.id, userState)
				socket.data.activeRoomId = membership.roomId
				socket.data.activeRoomCode = membership.roomCode
				socket.join(roomChannel(membership.roomId))

				const fileStructure = await getRoomFileStructure(membership.roomId)
				await seedFileTree(membership.roomId, fileStructure)
				const drawingData = await getRoomDrawingSnapshot(membership.roomId)
				const chatHistory = await getRoomChatHistory(membership.roomId)
				const allMembers = await getRoomMembers(membership.roomId)
				const members = allMembers.filter((m) => m.status === "ACTIVE")
				const activeUsers = getActiveUsersInRoom(membership.roomId)

				socket.emit(SocketEvent.JOIN_ACCEPTED, {
					user: userState,
					users: activeUsers,
					room,
					role: membership.role,
					members,
				})

				socket.emit(SocketEvent.ROOM_STATE_SYNC, {
					room,
					role: membership.role,
					fileStructure,
					drawingData,
					chatHistory,
					members,
					users: activeUsers,
				})

				socket.broadcast
					.to(roomChannel(membership.roomId))
					.emit(SocketEvent.MEMBER_JOINED, {
						user: userState,
					})
				socket.broadcast
					.to(roomChannel(membership.roomId))
					.emit(SocketEvent.USER_JOINED, {
						user: userState,
					})
				broadcastActiveUsers(membership.roomId)
				return
			} catch (error) {
				if (
					error instanceof AuthorizationError &&
					error.code !== "ACCESS_DENIED"
				) {
					socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
						code: error.code,
						error: error.message,
					})
					return
				}
			}

			// Not an active member yet -> create/verify pending request instead of entering!
			try {
				const created = await createJoinRequest({
					roomCodeOrId: room.id,
					userId: authUser.id,
					inviteToken:
						typeof inviteToken === "string" && inviteToken.length > 0
							? inviteToken
							: undefined,
				})

				socket.emit(SocketEvent.JOIN_PENDING, {
					request: created.request,
					room: created.room,
				})

				io.to(userChannel(created.room.ownerId)).emit(
					SocketEvent.JOIN_REQUEST_CREATED,
					{ request: created.request },
				)
				io.to(userChannel(created.room.ownerId)).emit(
					SocketEvent.NOTIFICATION,
					created.adminNotification,
				)
			} catch (error) {
				const err = error as { code?: string; message?: string }
				if (err.code === "DUPLICATE_PENDING_REQUEST") {
					socket.emit(SocketEvent.JOIN_PENDING, {
						room,
						duplicate: true,
					})
				} else {
					socket.emit(SocketEvent.AUTHORIZATION_ERROR, {
						code: err.code || "JOIN_DENIED",
						error: err.message || "Unable to join room",
					})
				}
			}
		})

		socket.on("disconnecting", () => {
			leaveActiveRoom(socket, true)
		})

		socket.on("disconnect", () => {
			leaveActiveRoom(socket, true)
			socketBuckets.delete(socket.id)
		})

		// File and directory mutations (requires edit_workspace)
		socket.on(SocketEvent.DIRECTORY_CREATED, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { parentDirId, newDirectory } = payload as Record<string, unknown>
			if (
				!isNonEmptyString(parentDirId, 128) ||
				!validateFileSystemTree(newDirectory) ||
				newDirectory.type !== "directory"
			) {
				return
			}

			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = addDirectoryChild(currentTree, parentDirId, newDirectory)
			await saveRoomFileStructure(membership.roomId, nextTree)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.DIRECTORY_CREATED, { parentDirId, newDirectory })
		})

		socket.on(SocketEvent.DIRECTORY_UPDATED, async (payload) => {
			if (!allowSocketEvent(socket.id, 40)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { dirId, children } = payload as Record<string, unknown>
			if (!Array.isArray(children)) return
			for (const child of children) {
				if (!validateFileSystemTree(child)) return
			}

			const currentTree = await getRoomFileStructure(membership.roomId)
			const targetId =
				typeof dirId === "string" && dirId.length > 0 ? dirId : currentTree.id
			const nextTree = updateDirectoryChildren(
				currentTree,
				targetId,
				children as FileSystemItem[],
			)
			await saveRoomFileStructure(membership.roomId, nextTree)
			await seedFileTree(membership.roomId, nextTree)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.DIRECTORY_UPDATED, { dirId: targetId, children })
		})

		socket.on(SocketEvent.DIRECTORY_RENAMED, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { dirId, newName } = payload as Record<string, unknown>
			if (!isNonEmptyString(dirId, 128) || !isNonEmptyString(newName, 255)) {
				return
			}
			let safeName: string
			try {
				safeName = validateSafeName(newName)
			} catch {
				return
			}
			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = renameTreeItem(
				currentTree,
				dirId,
				"directory",
				safeName,
			)
			await saveRoomFileStructure(membership.roomId, nextTree)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.DIRECTORY_RENAMED, { dirId, newName: safeName })
		})

		socket.on(SocketEvent.DIRECTORY_DELETED, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { dirId } = payload as Record<string, unknown>
			if (!isNonEmptyString(dirId, 128)) return

			const currentTree = await getRoomFileStructure(membership.roomId)
			if (currentTree.id === dirId) return
			const nextTree = deleteTreeItem(currentTree, dirId, "directory")
			await saveRoomFileStructure(membership.roomId, nextTree)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.DIRECTORY_DELETED, { dirId })
		})

		socket.on(SocketEvent.FILE_CREATED, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { parentDirId, newFile } = payload as Record<string, unknown>
			if (
				!isNonEmptyString(parentDirId, 128) ||
				!validateFileSystemTree(newFile) ||
				newFile.type !== "file"
			) {
				return
			}

			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = addDirectoryChild(currentTree, parentDirId, newFile)
			await saveRoomFileStructure(membership.roomId, nextTree)
			await seedYjsFile(membership.roomId, newFile.id, newFile.content || "")

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.FILE_CREATED, { parentDirId, newFile })
		})

		socket.on(SocketEvent.FILE_UPDATED, async (payload) => {
			if (!allowSocketEvent(socket.id, 120)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { fileId, newContent } = payload as Record<string, unknown>
			if (!isNonEmptyString(fileId, 128) || !isString(newContent)) return

			const doc = await getYjsDocument(membership.roomId, fileId)
			const text = doc.getText("content")
			if (text.toString() !== newContent) {
				doc.transact(() => {
					text.delete(0, text.length)
					text.insert(0, newContent)
				}, "file-update")
			}

			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = updateFileContentInTree(currentTree, fileId, newContent)
			await saveRoomFileStructure(membership.roomId, nextTree)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.FILE_UPDATED, { fileId, newContent })
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.DOCUMENT_UPDATED, { fileId, updatedBy: authUser.username })
		})

		socket.on(SocketEvent.FILE_RENAMED, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { fileId, newName } = payload as Record<string, unknown>
			if (!isNonEmptyString(fileId, 128) || !isNonEmptyString(newName, 255)) {
				return
			}
			let safeName: string
			try {
				safeName = validateSafeName(newName)
			} catch {
				return
			}

			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = renameTreeItem(currentTree, fileId, "file", safeName)
			await saveRoomFileStructure(membership.roomId, nextTree)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.FILE_RENAMED, { fileId, newName: safeName })
		})

		socket.on(SocketEvent.FILE_DELETED, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { fileId } = payload as Record<string, unknown>
			if (!isNonEmptyString(fileId, 128)) return

			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = deleteTreeItem(currentTree, fileId, "file")
			await saveRoomFileStructure(membership.roomId, nextTree)
			await destroyFileYjs(membership.roomId, fileId)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.FILE_DELETED, { fileId })
		})

		// Independent Yjs authorization on every sync, update, and awareness frame
		socket.on(SocketEvent.YJS_SYNC_REQUEST, async (payload) => {
			if (!allowSocketEvent(socket.id, 120)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { fileId, initialContent } = payload as Record<string, unknown>
			if (!isNonEmptyString(fileId, 128)) return

			const findPersistedContent = (item: FileSystemItem): string | null => {
				if (item.id === fileId && item.type === "file") {
					return item.content ?? ""
				}
				if (item.children) {
					for (const child of item.children) {
						const found = findPersistedContent(child)
						if (found !== null) return found
					}
				}
				return null
			}

			const persisted = findPersistedContent(
				await getRoomFileStructure(membership.roomId),
			)
			const content =
				persisted !== null
					? persisted
					: typeof initialContent === "string"
						? initialContent
						: ""
			const doc = await seedYjsFile(membership.roomId, fileId, content)
			socket.emit(SocketEvent.YJS_SYNC_RESPONSE, {
				fileId,
				state: Array.from(Y.encodeStateAsUpdate(doc)),
			})
		})

		socket.on(SocketEvent.YJS_UPDATE, async (payload) => {
			if (!allowSocketEvent(socket.id, 300)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { fileId, update } = payload as Record<string, unknown>
			if (!isNonEmptyString(fileId, 128) || !Array.isArray(update)) return
			if (update.length > 1_000_000) return
			if (
				!update.every(
					(value) => typeof value === "number" && value >= 0 && value <= 255,
				)
			) {
				return
			}

			const doc = await getYjsDocument(membership.roomId, fileId)
			Y.applyUpdate(doc, Uint8Array.from(update), socket.id)

			// Persist both Yjs CRDT binary state and file structure text to DB
			const documentId = buildDocumentId(membership.roomId, fileId)
			await saveRoomYjsState(
				documentId,
				membership.roomId,
				fileId,
				Y.encodeStateAsUpdate(doc),
			)
			const latestContent = doc.getText("content").toString()
			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = updateFileContentInTree(
				currentTree,
				fileId,
				latestContent,
			)
			await saveRoomFileStructure(membership.roomId, nextTree)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.YJS_UPDATE, { fileId, update })
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.DOCUMENT_UPDATED, {
					fileId,
					updatedBy: authUser.username,
				})
		})

		socket.on(SocketEvent.YJS_AWARENESS_UPDATE, async (payload) => {
			if (!allowSocketEvent(socket.id, 300)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { fileId, update, clientId } = payload as Record<string, unknown>
			if (
				!isNonEmptyString(fileId, 128) ||
				!Array.isArray(update) ||
				!Number.isInteger(clientId) ||
				!update.every(
					(value) => typeof value === "number" && value >= 0 && value <= 255,
				)
			) {
				return
			}

			const awareness = await getYjsAwareness(membership.roomId, fileId)
			applyAwarenessUpdate(awareness, Uint8Array.from(update), socket.id)
			const documentId = buildDocumentId(membership.roomId, fileId)
			let socketDocuments = socketAwarenessClients.get(socket.id)
			if (!socketDocuments) {
				socketDocuments = new Map()
				socketAwarenessClients.set(socket.id, socketDocuments)
			}
			socketDocuments.set(documentId, clientId as number)

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.YJS_AWARENESS_UPDATE, { fileId, update })
		})

		// Explicit Save persists the authoritative Y.Doc state without broadcasting overwrites
		socket.on(SocketEvent.SAVE_DOCUMENT, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "edit_workspace")
			if (!membership || !payload || typeof payload !== "object") return
			const { fileId } = payload as Record<string, unknown>
			if (!isNonEmptyString(fileId, 128)) return

			const doc = await getYjsDocument(membership.roomId, fileId)
			const documentId = buildDocumentId(membership.roomId, fileId)
			await saveRoomYjsState(
				documentId,
				membership.roomId,
				fileId,
				Y.encodeStateAsUpdate(doc),
			)
			const latestContent = doc.getText("content").toString()
			const currentTree = await getRoomFileStructure(membership.roomId)
			const nextTree = updateFileContentInTree(
				currentTree,
				fileId,
				latestContent,
			)
			await saveRoomFileStructure(membership.roomId, nextTree)
			socket.emit(SocketEvent.DOCUMENT_SAVED, {
				fileId,
				documentId: buildDocumentId(membership.roomCode, fileId),
				savedAt: new Date().toISOString(),
			})
		})

		// Presence updates (identity derived solely from authenticated socket)
		socket.on(SocketEvent.USER_OFFLINE, async () => {
			if (!allowSocketEvent(socket.id, 30)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership) return
			const existing = activeSocketUsers.get(socket.id)
			if (existing) {
				existing.status = USER_CONNECTION_STATUS.OFFLINE
				activeSocketUsers.set(socket.id, existing)
			}
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.USER_OFFLINE, { socketId: socket.id })
			broadcastActiveUsers(membership.roomId)
		})

		socket.on(SocketEvent.USER_ONLINE, async () => {
			if (!allowSocketEvent(socket.id, 30)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership) return
			const existing = activeSocketUsers.get(socket.id)
			if (existing) {
				existing.status = USER_CONNECTION_STATUS.ONLINE
				activeSocketUsers.set(socket.id, existing)
			}
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.USER_ONLINE, { socketId: socket.id })
			broadcastActiveUsers(membership.roomId)
		})

		// Chat messages (persisted + server-verified sender identity)
		socket.on(SocketEvent.SEND_MESSAGE, async (payload) => {
			if (!allowSocketEvent(socket.id, 30)) return
			const membership = await authorizeSocketRoom(socket, "send_chat")
			if (!membership || !payload || typeof payload !== "object") return

			const rawMessage = (payload as Record<string, unknown>).message
			if (!rawMessage || typeof rawMessage !== "object") return
			const msg = rawMessage as Record<string, unknown>
			if (!isNonEmptyString(msg.id, 128) || !isNonEmptyString(msg.message, 5000)) {
				return
			}

			const createdAt = new Date().toISOString()
			const persisted = await saveChatMessage({
				id: msg.id.trim(),
				roomId: membership.roomId,
				userId: authUser.id,
				username: authUser.username,
				message: msg.message.trim(),
				createdAt,
			})

			io.to(roomChannel(membership.roomId)).emit(SocketEvent.NEW_MESSAGE, {
				message: persisted,
			})
		})

		// Cursor & typing updates
		socket.on(SocketEvent.TYPING_START, async (payload) => {
			if (!allowSocketEvent(socket.id, 180)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { cursorPosition, selectionStart, selectionEnd, currentFile } =
				payload as Record<string, unknown>
			if (!isValidNumber(cursorPosition)) return
			const existing = activeSocketUsers.get(socket.id)
			if (!existing) return

			const updatedUser: User = {
				...existing,
				typing: true,
				cursorPosition,
				selectionStart: isValidNumber(selectionStart)
					? selectionStart
					: undefined,
				selectionEnd: isValidNumber(selectionEnd)
					? selectionEnd
					: undefined,
				currentFile:
					typeof currentFile === "string" || currentFile === null
						? currentFile
						: existing.currentFile,
			}
			activeSocketUsers.set(socket.id, updatedUser)
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.TYPING_START, { user: updatedUser })
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.CURSOR_UPDATED, { user: updatedUser })
		})

		socket.on(SocketEvent.TYPING_PAUSE, async () => {
			if (!allowSocketEvent(socket.id, 120)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership) return
			const existing = activeSocketUsers.get(socket.id)
			if (!existing) return

			const updatedUser: User = { ...existing, typing: false }
			activeSocketUsers.set(socket.id, updatedUser)
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.TYPING_PAUSE, { user: updatedUser })
		})

		socket.on(SocketEvent.CURSOR_MOVE, async (payload) => {
			if (!allowSocketEvent(socket.id, 180)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { cursorPosition, selectionStart, selectionEnd, currentFile } =
				payload as Record<string, unknown>
			if (!isValidNumber(cursorPosition)) return
			const existing = activeSocketUsers.get(socket.id)
			if (!existing) return

			const updatedUser: User = {
				...existing,
				cursorPosition,
				selectionStart: isValidNumber(selectionStart)
					? selectionStart
					: undefined,
				selectionEnd: isValidNumber(selectionEnd)
					? selectionEnd
					: undefined,
				currentFile:
					typeof currentFile === "string" || currentFile === null
						? currentFile
						: existing.currentFile,
			}
			activeSocketUsers.set(socket.id, updatedUser)
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.CURSOR_MOVE, { user: updatedUser })
			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.CURSOR_UPDATED, { user: updatedUser })
		})

		// Whiteboard drawing sync
		socket.on(SocketEvent.REQUEST_DRAWING, async () => {
			if (!allowSocketEvent(socket.id, 30)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership) return
			const drawingData = await getRoomDrawingSnapshot(membership.roomId)
			socket.emit(SocketEvent.SYNC_DRAWING, { drawingData })
		})

		socket.on(SocketEvent.DRAWING_UPDATE, async (payload) => {
			if (!allowSocketEvent(socket.id, 200)) return
			const membership = await authorizeSocketRoom(socket, "draw_whiteboard")
			if (!membership || !payload || typeof payload !== "object") return
			const { snapshot, fullSnapshot } = payload as Record<string, unknown>
			if (!snapshot || typeof snapshot !== "object") return

			if (fullSnapshot && typeof fullSnapshot === "object") {
				await saveRoomDrawingSnapshot(membership.roomId, fullSnapshot)
			}

			socket.broadcast
				.to(roomChannel(membership.roomId))
				.emit(SocketEvent.DRAWING_UPDATE, { snapshot })
		})

		// Authenticated WebRTC Video Meet signaling (same-room enforced)
		socket.on(SocketEvent.VIDEO_JOIN, async (payload) => {
			if (!allowSocketEvent(socket.id, 30)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership) return
			const media =
				payload && typeof payload === "object"
					? (payload as Record<string, unknown>)
					: {}
			socket.broadcast.to(roomChannel(membership.roomId)).emit(
				SocketEvent.VIDEO_JOIN,
				{
					socketId: socket.id,
					userId: authUser.id,
					username: authUser.username,
					micEnabled: Boolean(media.micEnabled),
					cameraEnabled: Boolean(media.cameraEnabled),
				},
			)
		})

		socket.on(SocketEvent.VIDEO_LEAVE, async () => {
			if (!allowSocketEvent(socket.id, 30)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership) return
			socket.broadcast.to(roomChannel(membership.roomId)).emit(
				SocketEvent.VIDEO_LEAVE,
				{ socketId: socket.id },
			)
		})

		socket.on(SocketEvent.VIDEO_OFFER, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { targetSocketId, sdp, micEnabled, cameraEnabled } =
				payload as Record<string, unknown>
			if (!isNonEmptyString(targetSocketId, 128) || !sdp) return
			const targetUser = activeSocketUsers.get(targetSocketId)
			if (!targetUser || targetUser.roomId !== membership.roomId) return

			io.to(targetSocketId).emit(SocketEvent.VIDEO_OFFER, {
				fromSocketId: socket.id,
				userId: authUser.id,
				username: authUser.username,
				sdp,
				micEnabled: Boolean(micEnabled),
				cameraEnabled: Boolean(cameraEnabled),
			})
		})

		socket.on(SocketEvent.VIDEO_ANSWER, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { targetSocketId, sdp } = payload as Record<string, unknown>
			if (!isNonEmptyString(targetSocketId, 128) || !sdp) return
			const targetUser = activeSocketUsers.get(targetSocketId)
			if (!targetUser || targetUser.roomId !== membership.roomId) return

			io.to(targetSocketId).emit(SocketEvent.VIDEO_ANSWER, {
				fromSocketId: socket.id,
				sdp,
			})
		})

		socket.on(SocketEvent.VIDEO_ICE_CANDIDATE, async (payload) => {
			if (!allowSocketEvent(socket.id, 240)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { targetSocketId, candidate } = payload as Record<string, unknown>
			if (!isNonEmptyString(targetSocketId, 128) || !candidate) return
			const targetUser = activeSocketUsers.get(targetSocketId)
			if (!targetUser || targetUser.roomId !== membership.roomId) return

			io.to(targetSocketId).emit(SocketEvent.VIDEO_ICE_CANDIDATE, {
				fromSocketId: socket.id,
				candidate,
			})
		})

		socket.on(SocketEvent.VIDEO_MEDIA_STATE, async (payload) => {
			if (!allowSocketEvent(socket.id, 60)) return
			const membership = await authorizeSocketRoom(socket, "view_room")
			if (!membership || !payload || typeof payload !== "object") return
			const { micEnabled, cameraEnabled } = payload as Record<string, unknown>
			socket.broadcast.to(roomChannel(membership.roomId)).emit(
				SocketEvent.VIDEO_MEDIA_STATE,
				{
					socketId: socket.id,
					micEnabled: Boolean(micEnabled),
					cameraEnabled: Boolean(cameraEnabled),
				},
			)
		})
	})

	return {
		io,
		emitToUser: (userId, event, payload) => {
			io.to(userChannel(userId)).emit(event, payload)
		},
		emitToRoom: (roomId, event, payload) => {
			io.to(roomChannel(roomId)).emit(event, payload)
		},
		evictUserFromRoom,
		closeRoomRealtime,
		broadcastActiveUsers,
		destroyRoomYjs: destroyAllRoomYjs,
	}
}
