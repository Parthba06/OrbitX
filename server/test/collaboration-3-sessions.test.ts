import assert from "assert"
import crypto from "crypto"
import { io as clientIo, Socket } from "socket.io-client"
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness"
import * as Y from "yjs"

process.env.NODE_ENV = "test"
process.env.JWT_ACCESS_SECRET = "test-access-secret-must-be-at-least-32-chars-01"
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-must-be-at-least-32-chars-02"

import { createOrbitXServer } from "../src/app"
import { closeDatabase } from "../src/db/database"
import { clearYjsMemoryForTest } from "../src/realtime/socketServer"
import { SocketEvent } from "../src/types/socket"

async function apiRequest<T = Record<string, unknown>>(
	baseUrl: string,
	method: string,
	path: string,
	body?: unknown,
	token?: string,
): Promise<{ status: number; data: T }> {
	const headers: Record<string, string> = { "Content-Type": "application/json" }
	if (token) headers.Authorization = `Bearer ${token}`
	const res = await fetch(`${baseUrl}/api${path}`, {
		method,
		headers,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	})
	return { status: res.status, data: (await res.json()) as T }
}

function connectSocket(baseUrl: string, token: string): Promise<Socket> {
	return new Promise((resolve, reject) => {
		const socket = clientIo(baseUrl, {
			path: "/socket.io",
			transports: ["websocket"],
			auth: { token },
			reconnection: false,
		})
		const timer = setTimeout(() => {
			socket.close()
			reject(new Error("Socket timeout"))
		}, 5000)
		socket.once("connect", () => {
			clearTimeout(timer)
			resolve(socket)
		})
		socket.once("connect_error", (err) => {
			clearTimeout(timer)
			socket.close()
			reject(err)
		})
	})
}

function waitForEvent<T = Record<string, unknown>>(
	socket: Socket,
	event: string,
	predicate?: (payload: T) => boolean,
	timeoutMs = 5000,
): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			socket.off(event, handler)
			reject(new Error(`Timeout waiting for ${event}`))
		}, timeoutMs)

		const handler = (payload: T) => {
			if (predicate && !predicate(payload)) return
			clearTimeout(timer)
			socket.off(event, handler)
			resolve(payload)
		}
		socket.on(event, handler)
	})
}

class TestYjsClient {
	readonly doc = new Y.Doc()
	readonly text = this.doc.getText("content")
	readonly awareness = new Awareness(this.doc)
	readonly documentId: string

	constructor(
		private socket: Socket,
		readonly roomCode: string,
		readonly fileId: string,
		username: string,
	) {
		this.documentId = `room:${roomCode}:file:${fileId}`
		this.awareness.setLocalState({ user: { name: username } })

		this.doc.on("update", (update: Uint8Array, origin: unknown) => {
			if (origin === "remote") return
			this.socket.emit(SocketEvent.YJS_UPDATE, {
				fileId: this.fileId,
				documentId: this.documentId,
				update: Array.from(update),
			})
		})

		this.socket.on(
			SocketEvent.YJS_UPDATE,
			(payload: { fileId: string; update: number[] }) => {
				if (payload.fileId !== this.fileId) return
				Y.applyUpdate(this.doc, Uint8Array.from(payload.update), "remote")
			},
		)
	}

	async sync(): Promise<void> {
		const respPromise = waitForEvent<{ fileId: string; state: number[] }>(
			this.socket,
			SocketEvent.YJS_SYNC_RESPONSE,
			(p) => p.fileId === this.fileId,
		)
		this.socket.emit(SocketEvent.YJS_SYNC_REQUEST, {
			fileId: this.fileId,
			documentId: this.documentId,
		})
		const resp = await respPromise
		Y.applyUpdate(this.doc, Uint8Array.from(resp.state), "remote")
	}

	insert(index: number, content: string): void {
		this.text.insert(index, content)
	}

	sendAwareness(): void {
		const update = encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
		this.socket.emit(SocketEvent.YJS_AWARENESS_UPDATE, {
			fileId: this.fileId,
			documentId: this.documentId,
			clientId: this.awareness.clientID,
			update: Array.from(update),
		})
	}
}

async function registerUser(baseUrl: string, username: string, email: string) {
	const res = await apiRequest<{
		user: { id: string; username: string }
		accessToken: string
	}>(baseUrl, "POST", "/auth/register", {
		username,
		email,
		password: "Password123",
	})
	assert.strictEqual(res.status, 201)
	return res.data
}

async function run() {
	const { httpServer } = await createOrbitXServer(":memory:")
	await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve))
	const port = (httpServer.address() as { port: number }).port
	const baseUrl = `http://127.0.0.1:${port}`
	const sockets: Socket[] = []

	try {
		const parth = await registerUser(baseUrl, "Parth", "parth@collab.dev")
		const akshat = await registerUser(baseUrl, "Akshat", "akshat@collab.dev")
		const rudra = await registerUser(baseUrl, "Rudra", "rudra@collab.dev")
		const user4 = await registerUser(baseUrl, "User4", "user4@collab.dev")

		// Parth creates room
		const roomRes = await apiRequest<{
			room: { id: string; roomCode: string }
		}>(baseUrl, "POST", "/rooms", { name: "Shared Doc Room" }, parth.accessToken)
		assert.strictEqual(roomRes.status, 201)
		const roomCode = roomRes.data.room.roomCode

		// Akshat, Rudra, User4 request & get approved
		for (const u of [akshat, rudra, user4]) {
			const reqRes = await apiRequest<{ request: { id: string } }>(
				baseUrl,
				"POST",
				`/rooms/${roomCode}/join-requests`,
				{},
				u.accessToken,
			)
			assert.strictEqual(reqRes.status, 201)
			const appRes = await apiRequest(
				baseUrl,
				"POST",
				`/rooms/${roomCode}/join-requests/${reqRes.data.request.id}/approve`,
				{ role: "MEMBER" },
				parth.accessToken,
			)
			assert.strictEqual(appRes.status, 200)
		}

		// Connect 3 primary sessions
		const sParth = await connectSocket(baseUrl, parth.accessToken)
		const sAkshat = await connectSocket(baseUrl, akshat.accessToken)
		const sRudra = await connectSocket(baseUrl, rudra.accessToken)
		sockets.push(sParth, sAkshat, sRudra)

		const joinRoom = async (sock: Socket) => {
			const syncPromise = waitForEvent<{
				fileStructure: { id: string; children: Array<{ id: string; name: string }> }
			}>(sock, SocketEvent.ROOM_STATE_SYNC)
			sock.emit(SocketEvent.JOIN_REQUEST, { roomId: roomCode })
			return syncPromise
		}

		const parthSync = await joinRoom(sParth)
		await joinRoom(sAkshat)
		await joinRoom(sRudra)

		const rootId = parthSync.fileStructure.id
		const mainPyId = crypto.randomUUID()
		const appJsId = crypto.randomUUID()

		// Create main.py and app.js and verify file creation sync
		const akshatCreatedMain = waitForEvent<{ newFile: { id: string } }>(
			sAkshat,
			SocketEvent.FILE_CREATED,
			(p) => p.newFile.id === mainPyId,
		)
		const rudraCreatedMain = waitForEvent<{ newFile: { id: string } }>(
			sRudra,
			SocketEvent.FILE_CREATED,
			(p) => p.newFile.id === mainPyId,
		)
		sParth.emit(SocketEvent.FILE_CREATED, {
			parentDirId: rootId,
			newFile: { id: mainPyId, name: "main.py", type: "file", content: "" },
		})
		await Promise.all([akshatCreatedMain, rudraCreatedMain])

		const akshatCreatedApp = waitForEvent<{ newFile: { id: string } }>(
			sAkshat,
			SocketEvent.FILE_CREATED,
			(p) => p.newFile.id === appJsId,
		)
		sParth.emit(SocketEvent.FILE_CREATED, {
			parentDirId: rootId,
			newFile: { id: appJsId, name: "app.js", type: "file", content: "" },
		})
		await akshatCreatedApp

		// All 3 connect to main.py using deterministic room:roomCode:file:fileId
		const yParth = new TestYjsClient(sParth, roomCode, mainPyId, "Parth")
		const yAkshat = new TestYjsClient(sAkshat, roomCode, mainPyId, "Akshat")
		const yRudra = new TestYjsClient(sRudra, roomCode, mainPyId, "Rudra")
		assert.strictEqual(yParth.documentId, `room:${roomCode}:file:${mainPyId}`)
		assert.strictEqual(yAkshat.documentId, yParth.documentId)
		assert.strictEqual(yRudra.documentId, yParth.documentId)

		await Promise.all([yParth.sync(), yAkshat.sync(), yRudra.sync()])

		// TEST A: Parth (ADMIN) types -> Akshat & Rudra immediately receive (NO Save)
		const aGotA = waitForEvent(sAkshat, SocketEvent.YJS_UPDATE)
		const rGotA = waitForEvent(sRudra, SocketEvent.YJS_UPDATE)
		yParth.insert(0, "print('admin')\n")
		await Promise.all([aGotA, rGotA])
		assert.strictEqual(yAkshat.text.toString(), "print('admin')\n")
		assert.strictEqual(yRudra.text.toString(), "print('admin')\n")

		// TEST B: Akshat (MEMBER) types -> Parth & Rudra immediately receive
		const pGotB = waitForEvent(sParth, SocketEvent.YJS_UPDATE)
		const rGotB = waitForEvent(sRudra, SocketEvent.YJS_UPDATE)
		yAkshat.insert(yAkshat.text.length, "print('akshat')\n")
		await Promise.all([pGotB, rGotB])
		assert.strictEqual(yParth.text.toString(), yAkshat.text.toString())
		assert.strictEqual(yRudra.text.toString(), yAkshat.text.toString())

		// TEST C: Rudra (MEMBER) types -> Parth & Akshat immediately receive
		const pGotC = waitForEvent(sParth, SocketEvent.YJS_UPDATE)
		const aGotC = waitForEvent(sAkshat, SocketEvent.YJS_UPDATE)
		yRudra.insert(yRudra.text.length, "print('rudra')\n")
		await Promise.all([pGotC, aGotC])
		assert.strictEqual(yParth.text.toString(), yRudra.text.toString())
		assert.strictEqual(yAkshat.text.toString(), yRudra.text.toString())

		// TEST D: Simultaneous edits by Parth & Akshat merge cleanly via Yjs
		yParth.insert(0, "# Header\n")
		yAkshat.insert(yAkshat.text.length, "# Footer\n")
		await new Promise((r) => setTimeout(r, 250))
		assert.strictEqual(yParth.text.toString(), yAkshat.text.toString())
		assert.strictEqual(yRudra.text.toString(), yParth.text.toString())
		assert.ok(yParth.text.toString().includes("# Header\n"))
		assert.ok(yParth.text.toString().includes("# Footer\n"))

		// Cursor / awareness synchronization
		const awarenessReceived = waitForEvent<{ fileId: string }>(
			sAkshat,
			SocketEvent.YJS_AWARENESS_UPDATE,
			(p) => p.fileId === mainPyId,
		)
		yParth.sendAwareness()
		await awarenessReceived

		// File-level isolation: editing app.js does NOT affect main.py
		const yParthApp = new TestYjsClient(sParth, roomCode, appJsId, "Parth")
		await yParthApp.sync()
		yParthApp.insert(0, "console.log('app');")
		await new Promise((r) => setTimeout(r, 100))
		assert.ok(!yParth.text.toString().includes("console.log"))

		// Explicit Save persists without broadcasting FILE_UPDATED
		let fileUpdatedBroadcasted = false
		sAkshat.once(SocketEvent.FILE_UPDATED, () => {
			fileUpdatedBroadcasted = true
		})
		const savedAck = waitForEvent<{ fileId: string }>(
			sParth,
			SocketEvent.DOCUMENT_SAVED,
		)
		sParth.emit(SocketEvent.SAVE_DOCUMENT, { fileId: mainPyId })
		await savedAck
		await new Promise((r) => setTimeout(r, 100))
		assert.strictEqual(fileUpdatedBroadcasted, false)

		// TEST E: 4th user joins -> receives current shared document state
		const sUser4 = await connectSocket(baseUrl, user4.accessToken)
		sockets.push(sUser4)
		await joinRoom(sUser4)
		const yUser4 = new TestYjsClient(sUser4, roomCode, mainPyId, "User4")
		await yUser4.sync()
		assert.strictEqual(yUser4.text.toString(), yParth.text.toString())

		// Simulate server Yjs memory wipe (restart) -> restores from SQLite
		const expectedBeforeRestart = yParth.text.toString()
		clearYjsMemoryForTest()
		const yAfterRestart = new TestYjsClient(sUser4, roomCode, mainPyId, "User4")
		await yAfterRestart.sync()
		assert.strictEqual(yAfterRestart.text.toString(), expectedBeforeRestart)

		// Access revocation: removing Rudra disconnects his Yjs provider & blocks updates
		const rudraRemoved = waitForEvent(sRudra, SocketEvent.MEMBER_REMOVED)
		const rmRes = await apiRequest(
			baseUrl,
			"DELETE",
			`/rooms/${roomCode}/members/${rudra.user.id}?revoke=true`,
			undefined,
			parth.accessToken,
		)
		assert.strictEqual(rmRes.status, 200)
		await rudraRemoved

		const rudraErr = waitForEvent<{ code: string }>(
			sRudra,
			SocketEvent.AUTHORIZATION_ERROR,
		)
		yRudra.insert(0, "hack")
		assert.strictEqual((await rudraErr).code, "NOT_IN_ROOM")

		console.log("All 3-session bidirectional Yjs collaboration tests (A-E) passed!")
	} finally {
		for (const s of sockets) s.close()
		await new Promise<void>((resolve) => httpServer.close(() => resolve()))
		await closeDatabase()
	}
	process.exit(0)
}

run().catch((err) => {
	console.error("3-session collaboration test failed:", err)
	process.exit(1)
})
