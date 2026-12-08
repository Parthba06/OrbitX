import assert from "assert"
import jwt from "jsonwebtoken"
import { io as clientIo, Socket } from "socket.io-client"
import * as Y from "yjs"

process.env.NODE_ENV = "test"
process.env.JWT_ACCESS_SECRET = "test-access-secret-must-be-at-least-32-chars-01"
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-must-be-at-least-32-chars-02"

import { createOrbitXServer } from "../src/app"
import { env } from "../src/config/env"
import { closeDatabase } from "../src/db/database"
import { SocketEvent } from "../src/types/socket"

interface ApiRes<T = Record<string, unknown>> {
	status: number
	data: T
}

async function apiRequest<T = Record<string, unknown>>(
	baseUrl: string,
	method: string,
	path: string,
	body?: unknown,
	token?: string,
): Promise<ApiRes<T>> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
	}
	if (token) {
		headers.Authorization = `Bearer ${token}`
	}
	const res = await fetch(`${baseUrl}/api${path}`, {
		method,
		headers,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	})
	const data = (await res.json()) as T
	return { status: res.status, data }
}

function connectSocket(
	baseUrl: string,
	token?: string,
): Promise<Socket> {
	return new Promise((resolve, reject) => {
		const socket = clientIo(baseUrl, {
			path: "/socket.io",
			transports: ["websocket"],
			auth: token ? { token } : undefined,
			reconnection: false,
		})

		const timer = setTimeout(() => {
			socket.close()
			reject(new Error("Socket connection timeout"))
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
	timeoutMs = 5000,
): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			socket.off(event, handler)
			reject(new Error(`Timed out waiting for event: ${event}`))
		}, timeoutMs)

		const handler = (payload: T) => {
			clearTimeout(timer)
			resolve(payload)
		}
		socket.once(event, handler)
	})
}

async function registerAccount(
	baseUrl: string,
	username: string,
	email: string,
	password: string,
) {
	const res = await apiRequest<{
		user: { id: string; username: string; email: string }
		accessToken: string
		refreshToken: string
	}>(baseUrl, "POST", "/auth/register", { username, email, password })
	assert.strictEqual(res.status, 201, `Register failed for ${username}`)
	return res.data
}

async function runTests() {
	const { httpServer } = await createOrbitXServer(":memory:")
	await new Promise<void>((resolve) => {
		httpServer.listen(0, "127.0.0.1", () => resolve())
	})
	const address = httpServer.address() as { port: number }
	const baseUrl = `http://127.0.0.1:${address.port}`
	const openSockets: Socket[] = []

	try {
		console.log("1. Testing Authentication & Security...")

		// Weak password rejected
		const weakRes = await apiRequest(baseUrl, "POST", "/auth/register", {
			username: "baduser",
			email: "bad@example.com",
			password: "short",
		})
		assert.strictEqual(weakRes.status, 400)

		// Register 4 acceptance test accounts + extra test user
		const parth = await registerAccount(baseUrl, "Parth", "parth@orbitx.dev", "Pass12345")
		const akshat = await registerAccount(baseUrl, "Akshat", "akshat@orbitx.dev", "Pass12345")
		const rudra = await registerAccount(baseUrl, "Rudra", "rudra@orbitx.dev", "Pass12345")
		const ashish = await registerAccount(baseUrl, "Ashish", "ashish@orbitx.dev", "Pass12345")
		const outsider = await registerAccount(baseUrl, "Outsider", "outsider@orbitx.dev", "Pass12345")

		// Duplicate registration rejected
		const dupReg = await apiRequest(baseUrl, "POST", "/auth/register", {
			username: "Parth",
			email: "parth2@orbitx.dev",
			password: "Pass12345",
		})
		assert.strictEqual(dupReg.status, 409)

		// Invalid credentials + brute-force lockout
		for (let i = 0; i < 4; i++) {
			const badLogin = await apiRequest(baseUrl, "POST", "/auth/login", {
				identifier: "outsider@orbitx.dev",
				password: "WrongPassword1",
			})
			assert.strictEqual(badLogin.status, 401)
		}
		const fifthFail = await apiRequest(baseUrl, "POST", "/auth/login", {
			identifier: "outsider@orbitx.dev",
			password: "WrongPassword1",
		})
		assert.strictEqual(fifthFail.status, 423)

		// Refresh token rotation & replay detection
		const refresh1 = await apiRequest<{
			accessToken: string
			refreshToken: string
		}>(baseUrl, "POST", "/auth/refresh", {
			refreshToken: akshat.refreshToken,
		})
		assert.strictEqual(refresh1.status, 200)
		assert.notStrictEqual(refresh1.data.refreshToken, akshat.refreshToken)

		// Reusing old refresh token triggers family revocation
		const replayAttempt = await apiRequest(baseUrl, "POST", "/auth/refresh", {
			refreshToken: akshat.refreshToken,
		})
		assert.strictEqual(replayAttempt.status, 401)
		const revokedNewAttempt = await apiRequest(baseUrl, "POST", "/auth/refresh", {
			refreshToken: refresh1.data.refreshToken,
		})
		assert.strictEqual(revokedNewAttempt.status, 401)

		// Re-login Akshat cleanly
		const akshatLogin = await apiRequest<{
			accessToken: string
			refreshToken: string
		}>(baseUrl, "POST", "/auth/login", {
			identifier: "akshat@orbitx.dev",
			password: "Pass12345",
		})
		assert.strictEqual(akshatLogin.status, 200)
		akshat.accessToken = akshatLogin.data.accessToken
		akshat.refreshToken = akshatLogin.data.refreshToken

		// Expired session token rejected
		const expiredToken = jwt.sign(
			{
				sub: parth.user.id,
				username: parth.user.username,
				email: parth.user.email,
				jti: "expired-jti",
				type: "access",
			},
			env.JWT_ACCESS_SECRET,
			{ expiresIn: -10 },
		)
		const expiredMe = await apiRequest(baseUrl, "GET", "/auth/me", undefined, expiredToken)
		assert.strictEqual(expiredMe.status, 401)

		// Logout revokes access token immediately
		const tempUser = await registerAccount(baseUrl, "TempUser", "temp@orbitx.dev", "Pass12345")
		const logoutRes = await apiRequest(
			baseUrl,
			"POST",
			"/auth/logout",
			{ refreshToken: tempUser.refreshToken },
			tempUser.accessToken,
		)
		assert.strictEqual(logoutRes.status, 200)
		const afterLogoutMe = await apiRequest(baseUrl, "GET", "/auth/me", undefined, tempUser.accessToken)
		assert.strictEqual(afterLogoutMe.status, 401)

		console.log("2. Testing Unauthenticated Socket Rejection...")
		let unauthRejected = false
		try {
			await connectSocket(baseUrl)
		} catch (err) {
			unauthRejected = (err as Error).message.includes("UNAUTHORIZED")
		}
		assert.strictEqual(unauthRejected, true, "Unauthenticated socket must be rejected")

		console.log("3. Testing 4-Account Acceptance Scenario & Real-Time Security...")
		// Unauthenticated room creation fails
		const unauthRoom = await apiRequest(baseUrl, "POST", "/rooms", { name: "NoAuth" })
		assert.strictEqual(unauthRoom.status, 401)

		// Step 1-2: Parth creates room -> backend generates unique OX-XXXXXXXX ID
		const createRoomRes = await apiRequest<{
			room: { id: string; roomCode: string; name: string; ownerId: string }
			invitationToken: string
		}>(baseUrl, "POST", "/rooms", { name: "OrbitX Development Team" }, parth.accessToken)
		assert.strictEqual(createRoomRes.status, 201)
		const room = createRoomRes.data.room
		assert.match(room.roomCode, /^OX-[0-9A-F]{8}$/)
		assert.strictEqual(room.ownerId, parth.user.id)

		// Connect authenticated sockets
		const parthSocket = await connectSocket(baseUrl, parth.accessToken)
		const akshatSocket = await connectSocket(baseUrl, akshat.accessToken)
		const rudraSocket = await connectSocket(baseUrl, rudra.accessToken)
		openSockets.push(parthSocket, akshatSocket, rudraSocket)

		// Parth enters his room as ADMIN
		const parthJoinPromise = waitForEvent<{
			role: string
			room: { roomCode: string }
		}>(parthSocket, SocketEvent.JOIN_ACCEPTED)
		parthSocket.emit(SocketEvent.JOIN_REQUEST, { roomId: room.roomCode })
		const parthJoined = await parthJoinPromise
		assert.strictEqual(parthJoined.role, "ADMIN")

		// Step 3-6: Akshat, Rudra, Ashish request access & Parth receives live notifications
		const parthNotif1 = waitForEvent<{ request: { id: string; username: string } }>(
			parthSocket,
			SocketEvent.JOIN_REQUEST_CREATED,
		)
		const akshatReqRes = await apiRequest<{ request: { id: string; status: string } }>(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/join-requests`,
			{ inviteToken: createRoomRes.data.invitationToken },
			akshat.accessToken,
		)
		assert.strictEqual(akshatReqRes.status, 201)
		assert.strictEqual(akshatReqRes.data.request.status, "PENDING")
		const notif1 = await parthNotif1
		assert.strictEqual(notif1.request.username, "Akshat")

		// Duplicate pending request prevented
		const dupReq = await apiRequest(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/join-requests`,
			{},
			akshat.accessToken,
		)
		assert.strictEqual(dupReq.status, 409)

		const parthNotif2 = waitForEvent<{ request: { id: string; username: string } }>(
			parthSocket,
			SocketEvent.JOIN_REQUEST_CREATED,
		)
		const rudraReqRes = await apiRequest<{ request: { id: string } }>(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/join-requests`,
			{},
			rudra.accessToken,
		)
		assert.strictEqual(rudraReqRes.status, 201)
		assert.strictEqual((await parthNotif2).request.username, "Rudra")

		const parthNotif3 = waitForEvent<{ request: { id: string; username: string } }>(
			parthSocket,
			SocketEvent.JOIN_REQUEST_CREATED,
		)
		const ashishReqRes = await apiRequest<{ request: { id: string } }>(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/join-requests`,
			{},
			ashish.accessToken,
		)
		assert.strictEqual(ashishReqRes.status, 201)
		assert.strictEqual((await parthNotif3).request.username, "Ashish")

		// Unauthorized approval attempt by Akshat or Rudra must fail with 403
		const unauthApprove = await apiRequest(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/join-requests/${rudraReqRes.data.request.id}/approve`,
			{},
			akshat.accessToken,
		)
		assert.strictEqual(unauthApprove.status, 403)

		// Unauthorized chat & Yjs updates before approval must fail
		const unauthYjsErr = waitForEvent<{ code: string }>(
			akshatSocket,
			SocketEvent.AUTHORIZATION_ERROR,
		)
		akshatSocket.emit(SocketEvent.YJS_UPDATE, { fileId: "fake", update: [0, 0] })
		assert.strictEqual((await unauthYjsErr).code, "NOT_IN_ROOM")

		// Step 7: Parth approves Akshat -> Akshat receives real-time approval notification
		const akshatApprovedNotif = waitForEvent<{ request: { status: string } }>(
			akshatSocket,
			SocketEvent.JOIN_REQUEST_APPROVED,
		)
		const approveAkshat = await apiRequest(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/join-requests/${akshatReqRes.data.request.id}/approve`,
			{ role: "MEMBER" },
			parth.accessToken,
		)
		assert.strictEqual(approveAkshat.status, 200)
		assert.strictEqual((await akshatApprovedNotif).request.status, "APPROVED")

		// Step 8: Parth rejects Rudra -> Rudra receives real-time rejection notification
		const rudraRejectedNotif = waitForEvent<{ request: { status: string } }>(
			rudraSocket,
			SocketEvent.JOIN_REQUEST_REJECTED,
		)
		const rejectRudra = await apiRequest(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/join-requests/${rudraReqRes.data.request.id}/reject`,
			{},
			parth.accessToken,
		)
		assert.strictEqual(rejectRudra.status, 200)
		assert.strictEqual((await rudraRejectedNotif).request.status, "REJECTED")

		// Step 9-12: Akshat enters the room and edits code via Yjs; Parth receives immediately
		const akshatJoinPromise = waitForEvent<{
			role: string
			fileStructure: { children: Array<{ id: string; name: string }> }
		}>(akshatSocket, SocketEvent.ROOM_STATE_SYNC)
		akshatSocket.emit(SocketEvent.JOIN_REQUEST, { roomId: room.roomCode })
		const akshatSync = await akshatJoinPromise
		assert.strictEqual(akshatSync.role, "MEMBER")
		const indexFileId = akshatSync.fileStructure.children[0].id

		// Both Parth and Akshat sync Y.Doc for index.js
		const parthDoc = new Y.Doc()
		const akshatDoc = new Y.Doc()

		const parthYjsResp = waitForEvent<{ fileId: string; state: number[] }>(
			parthSocket,
			SocketEvent.YJS_SYNC_RESPONSE,
		)
		parthSocket.emit(SocketEvent.YJS_SYNC_REQUEST, { fileId: indexFileId })
		Y.applyUpdate(parthDoc, Uint8Array.from((await parthYjsResp).state))

		const akshatYjsResp = waitForEvent<{ fileId: string; state: number[] }>(
			akshatSocket,
			SocketEvent.YJS_SYNC_RESPONSE,
		)
		akshatSocket.emit(SocketEvent.YJS_SYNC_REQUEST, { fileId: indexFileId })
		Y.applyUpdate(akshatDoc, Uint8Array.from((await akshatYjsResp).state))

		// Akshat makes a collaborative edit
		const parthReceivesEdit = waitForEvent<{ fileId: string; update: number[] }>(
			parthSocket,
			SocketEvent.YJS_UPDATE,
		)
		const beforeVec = Y.encodeStateVector(akshatDoc)
		akshatDoc.getText("content").insert(0, "// Edited by Akshat\n")
		const yjsUpdate = Y.encodeStateAsUpdate(akshatDoc, beforeVec)
		akshatSocket.emit(SocketEvent.YJS_UPDATE, {
			fileId: indexFileId,
			update: Array.from(yjsUpdate),
		})
		const relayed = await parthReceivesEdit
		Y.applyUpdate(parthDoc, Uint8Array.from(relayed.update))
		assert.ok(
			parthDoc.getText("content").toString().startsWith("// Edited by Akshat\n"),
			"Parth should immediately receive Akshat's Yjs edit",
		)

		// Verify normal member Akshat cannot call admin APIs (dashboard, role update, delete room)
		const memberDash = await apiRequest(
			baseUrl,
			"GET",
			`/rooms/${room.roomCode}/dashboard`,
			undefined,
			akshat.accessToken,
		)
		assert.strictEqual(memberDash.status, 403)
		const memberDeleteRoom = await apiRequest(
			baseUrl,
			"DELETE",
			`/rooms/${room.roomCode}`,
			undefined,
			akshat.accessToken,
		)
		assert.strictEqual(memberDeleteRoom.status, 403)

		// Step 13-14: Rudra tries entering through the same room ID -> denied
		const rudraJoinErr = waitForEvent<{ code: string }>(
			rudraSocket,
			SocketEvent.AUTHORIZATION_ERROR,
		)
		rudraSocket.emit(SocketEvent.JOIN_REQUEST, { roomId: room.roomCode })
		// Note: since Rudra had REJECTED (not PENDING), server creates a new pending request if allow_join_requests=1
		// Wait: let's verify Rudra did NOT receive JOIN_ACCEPTED!
		let rudraEntered = false
		rudraSocket.once(SocketEvent.JOIN_ACCEPTED, () => {
			rudraEntered = true
		})
		await Promise.race([
			waitForEvent(rudraSocket, SocketEvent.JOIN_PENDING, 1500).catch(() => null),
			rudraJoinErr.catch(() => null),
		])
		assert.strictEqual(rudraEntered, false, "Rejected user must NOT enter room")

		// Cross-room check: create Room 2 by Ashish, verify Akshat cannot access Room 2's Yjs or chat
		const room2Res = await apiRequest<{ room: { roomCode: string } }>(
			baseUrl,
			"POST",
			"/rooms",
			{ name: "Ashish Private Room" },
			ashish.accessToken,
		)
		assert.strictEqual(room2Res.status, 201)
		const room2Access = await apiRequest(
			baseUrl,
			"GET",
			`/rooms/${room2Res.data.room.roomCode}/dashboard`,
			undefined,
			akshat.accessToken,
		)
		assert.strictEqual(room2Access.status, 403)

		// Step 15-18: Parth removes Akshat -> Akshat loses access immediately & reconnect is rejected
		const akshatRemovedNotif = waitForEvent<{ status: string }>(
			akshatSocket,
			SocketEvent.MEMBER_REMOVED,
		)
		const removeAkshat = await apiRequest(
			baseUrl,
			"DELETE",
			`/rooms/${room.roomCode}/members/${akshat.user.id}?revoke=true`,
			undefined,
			parth.accessToken,
		)
		assert.strictEqual(removeAkshat.status, 200)
		assert.strictEqual((await akshatRemovedNotif).status, "REVOKED")

		// Akshat tries to send YJS_UPDATE after removal -> rejected
		const postRemovalYjsErr = waitForEvent<{ code: string }>(
			akshatSocket,
			SocketEvent.AUTHORIZATION_ERROR,
		)
		akshatSocket.emit(SocketEvent.YJS_UPDATE, {
			fileId: indexFileId,
			update: Array.from(yjsUpdate),
		})
		assert.strictEqual((await postRemovalYjsErr).code, "NOT_IN_ROOM")

		// Akshat attempts to reconnect to room -> rejected
		const akshatReconnectSocket = await connectSocket(baseUrl, akshat.accessToken)
		openSockets.push(akshatReconnectSocket)
		const reconnectDenied = waitForEvent<{ code: string }>(
			akshatReconnectSocket,
			SocketEvent.AUTHORIZATION_ERROR,
		)
		akshatReconnectSocket.emit(SocketEvent.JOIN_REQUEST, { roomId: room.roomCode })
		assert.strictEqual((await reconnectDenied).code, "ACCESS_REVOKED")

		// Invitation revocation invalidates old invite token
		const regenInvite = await apiRequest(
			baseUrl,
			"POST",
			`/rooms/${room.roomCode}/invitations/regenerate`,
			{},
			parth.accessToken,
		)
		assert.strictEqual(regenInvite.status, 200)
		const oldInviteCheck = await apiRequest(
			baseUrl,
			"GET",
			`/rooms/${room.roomCode}?invite=${encodeURIComponent(createRoomRes.data.invitationToken)}`,
			undefined,
			ashish.accessToken,
		)
		assert.strictEqual(oldInviteCheck.status, 403)

		// Room closure & reopening
		const closeRes = await apiRequest(
			baseUrl,
			"PATCH",
			`/rooms/${room.roomCode}`,
			{ status: "CLOSED" },
			parth.accessToken,
		)
		assert.strictEqual(closeRes.status, 200)
		const reopenRes = await apiRequest(
			baseUrl,
			"PATCH",
			`/rooms/${room.roomCode}`,
			{ status: "ACTIVE" },
			parth.accessToken,
		)
		assert.strictEqual(reopenRes.status, 200)

		// Step 19: Verify all administrative actions appear in audit log
		const finalDashboard = await apiRequest<{
			auditLogs: Array<{ action: string }>
			joinRequests: Array<{ username: string; status: string }>
		}>(baseUrl, "GET", `/rooms/${room.roomCode}/dashboard`, undefined, parth.accessToken)
		assert.strictEqual(finalDashboard.status, 200)

		const actions = new Set(finalDashboard.data.auditLogs.map((l) => l.action))
		assert.ok(actions.has("ROOM_CREATED"))
		assert.ok(actions.has("JOIN_REQUEST_CREATED"))
		assert.ok(actions.has("JOIN_REQUEST_APPROVED"))
		assert.ok(actions.has("JOIN_REQUEST_REJECTED"))
		assert.ok(actions.has("MEMBER_ACCESS_REVOKED"))
		assert.ok(actions.has("INVITATION_REGENERATED"))
		assert.ok(actions.has("ROOM_CLOSED"))
		assert.ok(actions.has("ROOM_REOPENED"))

		// Ashish remains PENDING
		const ashishLatest = finalDashboard.data.joinRequests.find(
			(r) => r.username === "Ashish",
		)
		assert.strictEqual(ashishLatest?.status, "PENDING")

		// 4. Multi-language Code Execution & RBAC tests
		console.log("4. Testing Authenticated Code Execution (JS, TS, Python, Java, C, C++)...")
		const unauthExec = await apiRequest(baseUrl, "POST", "/execute", {
			language: "javascript",
			files: [{ name: "index.js", content: "console.log(1)" }],
		})
		assert.strictEqual(unauthExec.status, 401)

		const nonMemberExec = await apiRequest(
			baseUrl,
			"POST",
			"/execute",
			{
				roomCode: room.roomCode,
				language: "javascript",
				files: [{ name: "index.js", content: "console.log(1)" }],
			},
			rudra.accessToken,
		)
		assert.strictEqual(nonMemberExec.status, 403)

		const runtimesRes = await apiRequest<Array<{ language: string }>>(
			baseUrl,
			"GET",
			"/runtimes",
			undefined,
			parth.accessToken,
		)
		assert.strictEqual(runtimesRes.status, 200)
		const availableLangs = new Set(runtimesRes.data.map((r) => r.language))

		const execSamples: Array<{
			language: string
			name: string
			content: string
			stdin?: string
			expected: string
		}> = [
			{
				language: "javascript",
				name: "index.js",
				content: `console.log("js-ok")`,
				expected: "js-ok",
			},
			{
				language: "typescript",
				name: "main.ts",
				content: `const msg: string = "ts-ok"; console.log(msg);`,
				expected: "ts-ok",
			},
			{
				language: "python",
				name: "app.py",
				content: `val = input().strip()\nprint("py-" + val)`,
				stdin: "ok\n",
				expected: "py-ok",
			},
			{
				language: "java",
				name: "index.java",
				content: `public class Main {\n  public static void main(String[] args) {\n    System.out.println("java-ok");\n  }\n}`,
				expected: "java-ok",
			},
			{
				language: "c",
				name: "main.c",
				content: `#include <stdio.h>\nint main(){ printf("c-ok\\n"); return 0; }`,
				expected: "c-ok",
			},
			{
				language: "c++",
				name: "main.cpp",
				content: `#include <iostream>\nint main(){ std::cout << "cpp-ok\\n"; return 0; }`,
				expected: "cpp-ok",
			},
		]

		for (const sample of execSamples) {
			if (!availableLangs.has(sample.language)) continue
			const execRes = await apiRequest<{
				run: { stdout: string; stderr: string; code: number }
			}>(
				baseUrl,
				"POST",
				"/execute",
				{
					roomCode: room.roomCode,
					language: sample.language,
					files: [{ name: sample.name, content: sample.content }],
					stdin: sample.stdin || "",
				},
				parth.accessToken,
			)
			assert.strictEqual(execRes.status, 200, `${sample.language} HTTP failed`)
			assert.strictEqual(execRes.data.run.code, 0, `${sample.language} stderr: ${execRes.data.run.stderr}`)
			assert.strictEqual(execRes.data.run.stdout.trim(), sample.expected)
		}

		// Room deletion disconnects remaining members
		const deleteRes = await apiRequest(
			baseUrl,
			"DELETE",
			`/rooms/${room.roomCode}`,
			undefined,
			parth.accessToken,
		)
		assert.strictEqual(deleteRes.status, 200)

		console.log("All security, RBAC, Yjs, and 4-account acceptance tests passed!")
	} finally {
		for (const s of openSockets) {
			s.close()
		}
		await new Promise<void>((resolve) => httpServer.close(() => resolve()))
		await closeDatabase()
	}
}

runTests().catch((err) => {
	console.error("Test suite failed:", err)
	process.exit(1)
})
