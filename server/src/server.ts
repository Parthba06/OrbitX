import express, { Response, Request } from "express"
import dotenv from "dotenv"
import http from "http"
import cors from "cors"
import { SocketEvent, SocketId } from "./types/socket"
import { USER_CONNECTION_STATUS, User } from "./types/user"
import { Server } from "socket.io"
import path from "path"
import * as Y from "yjs"
import {
	applyAwarenessUpdate,
	Awareness,
	encodeAwarenessUpdate,
	removeAwarenessStates,
} from "y-protocols/awareness"

dotenv.config()

const app = express()

app.use(express.json())

const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173")
	.split(",")
	.map((origin) => origin.trim())
	.filter(Boolean)

app.use(cors({ origin: allowedOrigins }))
app.use((req, res, next) => {
	res.on("finish", () => {
		if (res.statusCode >= 400) {
			console.error(`${req.method} ${req.originalUrl} failed with ${res.statusCode}`)
		}
	})
	next()
})

app.use(express.static(path.join(__dirname, "..", "public"))) // Serve static files

const server = http.createServer(app)
const io = new Server(server, {
	cors: {
		origin: allowedOrigins,
	},
	path: process.env.SOCKET_PATH || "/socket.io",
	maxHttpBufferSize: 5e6,
	pingTimeout: 60000,
})

let userSocketMap: User[] = []
const yjsDocuments = new Map<string, Y.Doc>()
const yjsAwareness = new Map<string, Awareness>()
const socketAwarenessClients = new Map<string, Map<string, number>>()

function getYjsDocument(roomId: string, fileId: string): Y.Doc {
	const documentId = `${roomId}:${fileId}`
	let doc = yjsDocuments.get(documentId)
	if (!doc) {
		doc = new Y.Doc()
		yjsDocuments.set(documentId, doc)
	}
	return doc
}

function getYjsAwareness(roomId: string, fileId: string): Awareness {
	const documentId = `${roomId}:${fileId}`
	let awareness = yjsAwareness.get(documentId)
	if (!awareness) {
		const doc = getYjsDocument(roomId, fileId)
		awareness = new Awareness(doc)
		awareness.setLocalState(null)
		yjsAwareness.set(documentId, awareness)
	}
	return awareness
}

function seedYjsFile(roomId: string, fileId: string, content: string): Y.Doc {
	const doc = getYjsDocument(roomId, fileId)
	const text = doc.getText("content")
	if (text.length === 0 && content.length > 0) {
		doc.transact(() => text.insert(0, content), "file-structure")
	}
	return doc
}

function removeSocketAwareness(socketId: string) {
	const documents = socketAwarenessClients.get(socketId)
	if (!documents) return
	for (const [documentId, clientId] of documents) {
		const awareness = yjsAwareness.get(documentId)
		if (awareness) {
			removeAwarenessStates(awareness, [clientId], "socket-disconnect")
			const update = encodeAwarenessUpdate(awareness, [clientId])
			const separator = documentId.indexOf(":")
			const roomId = documentId.slice(0, separator)
			const fileId = documentId.slice(separator + 1)
			io.to(roomId).emit(SocketEvent.YJS_AWARENESS_UPDATE, {
				fileId,
				update: Array.from(update),
			})
		}
	}
	socketAwarenessClients.delete(socketId)
}

function seedFileTree(roomId: string, item: unknown) {
	if (!item || typeof item !== "object") return
	const value = item as Record<string, unknown>
	if (
		value.type === "file" &&
		isNonEmptyString(value.id, 128) &&
		typeof value.content === "string"
	) {
		seedYjsFile(roomId, value.id, value.content)
	}
	if (Array.isArray(value.children)) {
		for (const child of value.children) seedFileTree(roomId, child)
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

function isValidFileSystemItem(value: unknown): boolean {
	if (!value || typeof value !== "object") return false
	const item = value as Record<string, unknown>
	if (!isNonEmptyString(item.id, 128) || !isNonEmptyString(item.name, 255)) {
		return false
	}
	if (item.type !== "file" && item.type !== "directory") return false
	if (item.content !== undefined && !isString(item.content)) return false
	if (item.children !== undefined && !Array.isArray(item.children)) return false
	return true
}

// Function to get all users in a room
function getUsersInRoom(roomId: string): User[] {
	return userSocketMap.filter((user) => user.roomId === roomId)
}

// Function to get room id by socket id
function getRoomId(socketId: SocketId): string | null {
	const roomId = userSocketMap.find(
		(user) => user.socketId === socketId
	)?.roomId

	if (!roomId) {
		console.error("Room ID is undefined for socket ID:", socketId)
		return null
	}
	return roomId
}

function getUserBySocketId(socketId: SocketId): User | null {
	const user = userSocketMap.find((user) => user.socketId === socketId)
	if (!user) {
		console.error("User not found for socket ID:", socketId)
		return null
	}
	return user
}

function removeUserFromRoom(socket: { id: string; broadcast: { to: (room: string) => { emit: (event: string, data: unknown) => void } }; leave: (room: string) => void }) {
	const user = userSocketMap.find((u) => u.socketId === socket.id)
	if (!user) return
	userSocketMap = userSocketMap.filter((u) => u.socketId !== socket.id)
	socket.broadcast
		.to(user.roomId)
		.emit(SocketEvent.USER_DISCONNECTED, { user })
	socket.leave(user.roomId)
}

io.on("connection", (socket) => {
	console.log(`Client connected: ${socket.id}`)

	// Handle user actions
	socket.on(SocketEvent.JOIN_REQUEST, (payload) => {
		if (!payload || typeof payload !== "object") return
		const rawRoomId = (payload as Record<string, unknown>).roomId
		const rawUsername = (payload as Record<string, unknown>).username
		if (!isNonEmptyString(rawRoomId, 128) || !isNonEmptyString(rawUsername, 64)) {
			return
		}
		const roomId = rawRoomId.trim()
		const username = rawUsername.trim()
		if (roomId.length < 5 || username.length < 3) {
			return
		}

		// Idempotent re-join for same socket in same room
		const existingSocketUser = userSocketMap.find(
			(u) => u.socketId === socket.id
		)
		if (existingSocketUser) {
			if (
				existingSocketUser.roomId === roomId &&
				existingSocketUser.username === username
			) {
				socket.join(roomId)
				const users = getUsersInRoom(roomId)
				io.to(socket.id).emit(SocketEvent.JOIN_ACCEPTED, {
					user: existingSocketUser,
					users,
				})
				return
			}
			removeUserFromRoom(socket)
		}

		// Check if username exists in the target room
		const isUsernameExist = getUsersInRoom(roomId).some(
			(u) => u.username === username
		)
		if (isUsernameExist) {
			io.to(socket.id).emit(SocketEvent.USERNAME_EXISTS)
			return
		}

		const user: User = {
			username,
			roomId,
			status: USER_CONNECTION_STATUS.ONLINE,
			cursorPosition: 0,
			typing: false,
			socketId: socket.id,
			currentFile: null,
		}
		userSocketMap.push(user)
		socket.join(roomId)
		console.log(`Room joined: ${username} -> ${roomId}`)
		socket.broadcast.to(roomId).emit(SocketEvent.USER_JOINED, { user })
		const users = getUsersInRoom(roomId)
		io.to(socket.id).emit(SocketEvent.JOIN_ACCEPTED, { user, users })
	})

	socket.on("disconnecting", () => {
		removeSocketAwareness(socket.id)
		removeUserFromRoom(socket)
	})

	socket.on("disconnect", (reason) => {
		removeUserFromRoom(socket)
		console.log(`Client disconnected: ${socket.id} (${reason})`)
	})

	// Handle file actions
	socket.on(SocketEvent.SYNC_FILE_STRUCTURE, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { fileStructure, openFiles, activeFile, socketId } =
			payload as Record<string, unknown>
		if (
			!isNonEmptyString(socketId, 128) ||
			!isValidFileSystemItem(fileStructure) ||
			!Array.isArray(openFiles)
		) {
			return
		}
		const sender = getUserBySocketId(socket.id)
		const target = getUserBySocketId(socketId)
		if (!sender || !target || sender.socketId === target.socketId) return
		if (sender.roomId !== target.roomId) return
		seedFileTree(sender.roomId, fileStructure)

		io.to(target.socketId).emit(SocketEvent.SYNC_FILE_STRUCTURE, {
			fileStructure,
			openFiles,
			activeFile: activeFile ?? null,
		})
	})

	socket.on(SocketEvent.DIRECTORY_CREATED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { parentDirId, newDirectory } = payload as Record<string, unknown>
		if (
			!isNonEmptyString(parentDirId, 128) ||
			!isValidFileSystemItem(newDirectory)
		) {
			return
		}
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		socket.broadcast.to(roomId).emit(SocketEvent.DIRECTORY_CREATED, {
			parentDirId,
			newDirectory,
		})
	})

	socket.on(SocketEvent.DIRECTORY_UPDATED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { dirId, children } = payload as Record<string, unknown>
		if (typeof dirId !== "string" || dirId.length > 128 || !Array.isArray(children)) {
			return
		}
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		socket.broadcast.to(roomId).emit(SocketEvent.DIRECTORY_UPDATED, {
			dirId,
			children,
		})
	})

	socket.on(SocketEvent.DIRECTORY_RENAMED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { dirId, newName } = payload as Record<string, unknown>
		if (!isNonEmptyString(dirId, 128) || !isNonEmptyString(newName, 255)) {
			return
		}
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		socket.broadcast.to(roomId).emit(SocketEvent.DIRECTORY_RENAMED, {
			dirId,
			newName,
		})
	})

	socket.on(SocketEvent.DIRECTORY_DELETED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { dirId } = payload as Record<string, unknown>
		if (!isNonEmptyString(dirId, 128)) return
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		socket.broadcast
			.to(roomId)
			.emit(SocketEvent.DIRECTORY_DELETED, { dirId })
	})

	socket.on(SocketEvent.FILE_CREATED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { parentDirId, newFile } = payload as Record<string, unknown>
		if (!isNonEmptyString(parentDirId, 128) || !isValidFileSystemItem(newFile)) {
			return
		}
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		const file = newFile as Record<string, unknown>
		if (typeof file.content === "string" && isNonEmptyString(file.id, 128)) {
			seedYjsFile(roomId, file.id, file.content)
		}
		socket.broadcast
			.to(roomId)
			.emit(SocketEvent.FILE_CREATED, { parentDirId, newFile })
	})

	socket.on(SocketEvent.FILE_UPDATED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { fileId, newContent } = payload as Record<string, unknown>
		if (!isNonEmptyString(fileId, 128) || !isString(newContent)) return
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		const doc = getYjsDocument(roomId, fileId)
		const text = doc.getText("content")
		if (text.toString() !== newContent) {
			doc.transact(() => {
				text.delete(0, text.length)
				text.insert(0, newContent)
			}, "file-update")
		}
		socket.broadcast.to(roomId).emit(SocketEvent.FILE_UPDATED, {
			fileId,
			newContent,
		})
	})

	socket.on(SocketEvent.FILE_RENAMED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { fileId, newName } = payload as Record<string, unknown>
		if (!isNonEmptyString(fileId, 128) || !isNonEmptyString(newName, 255)) {
			return
		}
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		socket.broadcast.to(roomId).emit(SocketEvent.FILE_RENAMED, {
			fileId,
			newName,
		})
	})

	socket.on(SocketEvent.FILE_DELETED, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { fileId } = payload as Record<string, unknown>
		if (!isNonEmptyString(fileId, 128)) return
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		const documentId = `${roomId}:${fileId}`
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
		socket.broadcast.to(roomId).emit(SocketEvent.FILE_DELETED, { fileId })
	})

	socket.on(SocketEvent.YJS_SYNC_REQUEST, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { fileId, initialContent } = payload as Record<string, unknown>
		if (!isNonEmptyString(fileId, 128)) return
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		const content = typeof initialContent === "string" ? initialContent : ""
		const doc = seedYjsFile(roomId, fileId, content)
		io.to(socket.id).emit(SocketEvent.YJS_SYNC_RESPONSE, {
			fileId,
			state: Array.from(Y.encodeStateAsUpdate(doc)),
		})
	})

	socket.on(SocketEvent.YJS_UPDATE, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { fileId, update } = payload as Record<string, unknown>
		if (!isNonEmptyString(fileId, 128) || !Array.isArray(update)) return
		if (!update.every((value) => typeof value === "number" && value >= 0 && value <= 255)) return
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		const doc = getYjsDocument(roomId, fileId)
		Y.applyUpdate(doc, Uint8Array.from(update), socket.id)
		socket.broadcast.to(roomId).emit(SocketEvent.YJS_UPDATE, {
			fileId,
			update,
		})
	})

	socket.on(SocketEvent.YJS_AWARENESS_UPDATE, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { fileId, update, clientId } = payload as Record<string, unknown>
		if (
			!isNonEmptyString(fileId, 128) ||
			!Array.isArray(update) ||
			!Number.isInteger(clientId) ||
			!update.every((value) => typeof value === "number" && value >= 0 && value <= 255)
		) return
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		const awareness = getYjsAwareness(roomId, fileId)
		applyAwarenessUpdate(awareness, Uint8Array.from(update), socket.id)
		const documentId = `${roomId}:${fileId}`
		let socketDocuments = socketAwarenessClients.get(socket.id)
		if (!socketDocuments) {
			socketDocuments = new Map()
			socketAwarenessClients.set(socket.id, socketDocuments)
		}
		socketDocuments.set(documentId, clientId as number)
		socket.broadcast.to(roomId).emit(SocketEvent.YJS_AWARENESS_UPDATE, {
			fileId,
			update,
		})
	})

	// Handle user status (always derive socketId from authenticated socket, never client payload)
	socket.on(SocketEvent.USER_OFFLINE, () => {
		const user = getUserBySocketId(socket.id)
		if (!user) return
		userSocketMap = userSocketMap.map((u) =>
			u.socketId === socket.id
				? { ...u, status: USER_CONNECTION_STATUS.OFFLINE }
				: u
		)
		socket.broadcast
			.to(user.roomId)
			.emit(SocketEvent.USER_OFFLINE, { socketId: socket.id })
	})

	socket.on(SocketEvent.USER_ONLINE, () => {
		const user = getUserBySocketId(socket.id)
		if (!user) return
		userSocketMap = userSocketMap.map((u) =>
			u.socketId === socket.id
				? { ...u, status: USER_CONNECTION_STATUS.ONLINE }
				: u
		)
		socket.broadcast
			.to(user.roomId)
			.emit(SocketEvent.USER_ONLINE, { socketId: socket.id })
	})

	// Handle chat actions (enforce server-verified username)
	socket.on(SocketEvent.SEND_MESSAGE, (payload) => {
		if (!payload || typeof payload !== "object") return
		const rawMessage = (payload as Record<string, unknown>).message
		if (!rawMessage || typeof rawMessage !== "object") return
		const msg = rawMessage as Record<string, unknown>
		if (!isNonEmptyString(msg.id, 128) || !isNonEmptyString(msg.message, 5000)) {
			return
		}
		const sender = getUserBySocketId(socket.id)
		if (!sender) return

		const verifiedMessage = {
			id: msg.id,
			message: msg.message,
			username: sender.username,
			timestamp: isNonEmptyString(msg.timestamp, 64)
				? msg.timestamp
				: new Date().toISOString(),
		}
		socket.broadcast
			.to(sender.roomId)
			.emit(SocketEvent.RECEIVE_MESSAGE, { message: verifiedMessage })
	})

	// Handle cursor position and selection
	socket.on(SocketEvent.TYPING_START, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { cursorPosition, selectionStart, selectionEnd, currentFile } =
			payload as Record<string, unknown>
		if (!isValidNumber(cursorPosition)) return
		const user = getUserBySocketId(socket.id)
		if (!user) return

		const updatedUser: User = {
			...user,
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
					: user.currentFile,
		}
		userSocketMap = userSocketMap.map((u) =>
			u.socketId === socket.id ? updatedUser : u
		)
		socket.broadcast
			.to(user.roomId)
			.emit(SocketEvent.TYPING_START, { user: updatedUser })
	})

	socket.on(SocketEvent.TYPING_PAUSE, () => {
		const user = getUserBySocketId(socket.id)
		if (!user) return
		const updatedUser: User = { ...user, typing: false }
		userSocketMap = userSocketMap.map((u) =>
			u.socketId === socket.id ? updatedUser : u
		)
		socket.broadcast
			.to(user.roomId)
			.emit(SocketEvent.TYPING_PAUSE, { user: updatedUser })
	})

	// Handle cursor movement without typing
	socket.on(SocketEvent.CURSOR_MOVE, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { cursorPosition, selectionStart, selectionEnd, currentFile } =
			payload as Record<string, unknown>
		if (!isValidNumber(cursorPosition)) return
		const user = getUserBySocketId(socket.id)
		if (!user) return

		const updatedUser: User = {
			...user,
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
					: user.currentFile,
		}
		userSocketMap = userSocketMap.map((u) =>
			u.socketId === socket.id ? updatedUser : u
		)
		socket.broadcast
			.to(user.roomId)
			.emit(SocketEvent.CURSOR_MOVE, { user: updatedUser })
	})

	socket.on(SocketEvent.REQUEST_DRAWING, () => {
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		socket.broadcast
			.to(roomId)
			.emit(SocketEvent.REQUEST_DRAWING, { socketId: socket.id })
	})

	socket.on(SocketEvent.SYNC_DRAWING, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { drawingData, socketId } = payload as Record<string, unknown>
		if (!isNonEmptyString(socketId, 128)) return
		const sender = getUserBySocketId(socket.id)
		const target = getUserBySocketId(socketId)
		if (!sender || !target || sender.socketId === target.socketId) return
		if (sender.roomId !== target.roomId) return

		io.to(target.socketId).emit(SocketEvent.SYNC_DRAWING, {
			drawingData: drawingData ?? null,
		})
	})

	socket.on(SocketEvent.DRAWING_UPDATE, (payload) => {
		if (!payload || typeof payload !== "object") return
		const { snapshot } = payload as Record<string, unknown>
		if (!snapshot || typeof snapshot !== "object") return
		const roomId = getRoomId(socket.id)
		if (!roomId) return
		socket.broadcast.to(roomId).emit(SocketEvent.DRAWING_UPDATE, {
			snapshot,
		})
	})
})

const PORT = Number(process.env.PORT || 3000)
const HOST = process.env.HOST || "0.0.0.0"

console.log(`Socket.IO initialized on path ${process.env.SOCKET_PATH || "/socket.io"}`)

app.get("/health", (_req: Request, res: Response) => {
	res.status(200).json({ status: "ok" })
})

app.get("/", (req: Request, res: Response) => {
	// Send the index.html file
	res.sendFile(path.join(__dirname, "..", "public", "index.html"))
})

server.listen(PORT, HOST, () => {
	console.log(`Server started on ${HOST}`)
	console.log(`API listening on port ${PORT}`)
})
