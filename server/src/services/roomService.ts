import crypto from "crypto"
import { DbClient, getDb, withTransaction } from "../db/database"
import { recordAuditLog } from "./auditService"
import { sha256 } from "./authService"
import {
	AuthorizationError,
	MemberStatus,
	requireActiveRoomAccess,
	RoomRole,
	RoomStatus,
} from "./rbacService"

export interface FileSystemItem {
	id: string
	name: string
	type: "file" | "directory"
	content?: string
	children?: FileSystemItem[]
	isOpen?: boolean
}

export interface RoomSummary {
	id: string
	roomCode: string
	name: string
	ownerId: string
	ownerUsername: string
	status: RoomStatus
	allowJoinRequests: boolean
	memberCount: number
	createdAt: string
	updatedAt: string
}

export interface RoomMemberInfo {
	id: string
	userId: string
	username: string
	email: string
	role: RoomRole
	status: MemberStatus
	joinedAt: string
	updatedAt: string
}

export interface JoinRequestInfo {
	id: string
	roomId: string
	roomCode: string
	userId: string
	username: string
	email: string
	status: "PENDING" | "APPROVED" | "REJECTED" | "REVOKED"
	requestedAt: string
	reviewedAt: string | null
	reviewedBy: string | null
}

export interface InvitationInfo {
	id: string
	roomId: string
	expiresAt: string
	revokedAt: string | null
	createdAt: string
}

export interface NotificationInfo {
	id: string
	userId: string
	roomId: string | null
	type: string
	message: string
	metadata: Record<string, unknown> | null
	isRead: boolean
	createdAt: string
}

export interface PersistedChatMessage {
	id: string
	roomId: string
	userId: string
	username: string
	message: string
	timestamp: string
	deletedAt?: string | null
}

export class RoomServiceError extends Error {
	constructor(
		message: string,
		public readonly statusCode: number,
		public readonly code: string,
	) {
		super(message)
		this.name = "RoomServiceError"
	}
}

export function createInitialFileStructure(): FileSystemItem {
	return {
		id: crypto.randomUUID(),
		name: "root",
		type: "directory",
		children: [
			{
				id: crypto.randomUUID(),
				type: "file",
				name: "index.js",
				content: `function sayHi() {\n  console.log("👋 Hello world");\n}\n\nsayHi()`,
			},
		],
	}
}

export function validateSafeName(name: string): string {
	const trimmed = name.trim()
	if (
		!trimmed ||
		trimmed.length > 255 ||
		trimmed === "." ||
		trimmed === ".." ||
		/[\\/\0<>:"|?*]/.test(trimmed)
	) {
		throw new RoomServiceError(
			"Invalid file or directory name",
			400,
			"INVALID_NAME",
		)
	}
	return trimmed
}

function generateSecureRoomCode(): string {
	return `OX-${crypto.randomBytes(4).toString("hex").toUpperCase()}`
}

async function createInvitationRecord(
	roomId: string,
	createdBy: string,
	expiresInHours = 72,
	tx?: DbClient,
): Promise<{ token: string; invitation: InvitationInfo }> {
	const db = tx || getDb()
	const id = crypto.randomUUID()
	const token = crypto.randomBytes(24).toString("base64url")
	const tokenHash = sha256(token)
	const now = new Date()
	const expiresAt = new Date(
		now.getTime() + expiresInHours * 60 * 60 * 1000,
	).toISOString()

	await db.run(
		`INSERT INTO room_invitations (id, room_id, token_hash, expires_at, created_by, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		id,
		roomId,
		tokenHash,
		expiresAt,
		createdBy,
		now.toISOString(),
	)

	return {
		token,
		invitation: {
			id,
			roomId,
			expiresAt,
			revokedAt: null,
			createdAt: now.toISOString(),
		},
	}
}

export async function createNotification(input: {
	userId: string
	roomId?: string | null
	type: string
	message: string
	metadata?: Record<string, unknown>
}): Promise<NotificationInfo> {
	const db = getDb()
	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null

	await db.run(
		`INSERT INTO notifications (id, user_id, room_id, type, message, metadata_json, is_read, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
		id,
		input.userId,
		input.roomId ?? null,
		input.type,
		input.message,
		metadataJson,
		now,
	)

	return {
		id,
		userId: input.userId,
		roomId: input.roomId ?? null,
		type: input.type,
		message: input.message,
		metadata: input.metadata ?? null,
		isRead: false,
		createdAt: now,
	}
}

export async function getRoomByCodeOrId(
	roomCodeOrId: string,
): Promise<RoomSummary | null> {
	const db = getDb()
	const normalized = roomCodeOrId.trim()
	const row = await db.get(
		`SELECT
			r.*,
			u.username AS owner_username,
			(SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.id AND m.status = 'ACTIVE') AS member_count
		FROM rooms r
		JOIN users u ON u.id = r.owner_id
		WHERE r.id = ? OR UPPER(r.room_code) = UPPER(?)`,
		normalized,
		normalized,
	)

	if (!row) return null

	return {
		id: String(row.id),
		roomCode: String(row.room_code),
		name: String(row.name),
		ownerId: String(row.owner_id),
		ownerUsername: String(row.owner_username),
		status: String(row.status) as RoomStatus,
		allowJoinRequests: Number(row.allow_join_requests) === 1,
		memberCount: Number(row.member_count || 0),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	}
}

export async function createRoom(input: {
	ownerId: string
	name: string
}): Promise<{ room: RoomSummary; invitationToken: string }> {
	const db = getDb()
	const cleanName = input.name.trim()
	if (cleanName.length < 3 || cleanName.length > 80) {
		throw new RoomServiceError(
			"Room name must be between 3 and 80 characters",
			400,
			"INVALID_ROOM_NAME",
		)
	}

	let roomCode = generateSecureRoomCode()
	for (let attempt = 0; attempt < 10; attempt++) {
		const exists = await db.get(
			"SELECT id FROM rooms WHERE room_code = ?",
			roomCode,
		)
		if (!exists) break
		roomCode = generateSecureRoomCode()
	}

	const roomId = crypto.randomUUID()
	const now = new Date().toISOString()
	const initialFiles = JSON.stringify(createInitialFileStructure())

	const invitationToken = await withTransaction(async (tx) => {
		await tx.run(
			`INSERT INTO rooms (
				id, room_code, name, owner_id, status, allow_join_requests,
				file_structure_json, drawing_snapshot_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'ACTIVE', 1, ?, NULL, ?, ?)`,
			roomId,
			roomCode,
			cleanName,
			input.ownerId,
			initialFiles,
			now,
			now,
		)

		await tx.run(
			`INSERT INTO room_members (id, room_id, user_id, role, status, joined_at, updated_at)
			 VALUES (?, ?, ?, 'ADMIN', 'ACTIVE', ?, ?)`,
			crypto.randomUUID(),
			roomId,
			input.ownerId,
			now,
			now,
		)

		const { token } = await createInvitationRecord(
			roomId,
			input.ownerId,
			72,
			tx,
		)
		return token
	})

	await recordAuditLog({
		actorId: input.ownerId,
		roomId,
		action: "ROOM_CREATED",
		metadata: { roomCode, name: cleanName },
	})

	const room = (await getRoomByCodeOrId(roomId))!
	return { room, invitationToken }
}

export async function listRoomsForUser(userId: string): Promise<{
	memberRooms: Array<RoomSummary & { role: RoomRole }>
	pendingRequests: JoinRequestInfo[]
}> {
	const db = getDb()
	const memberRows = await db.all(
		`SELECT
			r.*,
			u.username AS owner_username,
			m.role AS user_role,
			(SELECT COUNT(*) FROM room_members m2 WHERE m2.room_id = r.id AND m2.status = 'ACTIVE') AS member_count
		FROM room_members m
		JOIN rooms r ON r.id = m.room_id
		JOIN users u ON u.id = r.owner_id
		WHERE m.user_id = ? AND m.status = 'ACTIVE' AND r.status != 'DELETED'
		ORDER BY r.updated_at DESC`,
		userId,
	)

	const memberRooms = memberRows.map((row) => ({
		id: String(row.id),
		roomCode: String(row.room_code),
		name: String(row.name),
		ownerId: String(row.owner_id),
		ownerUsername: String(row.owner_username),
		status: String(row.status) as RoomStatus,
		allowJoinRequests: Number(row.allow_join_requests) === 1,
		memberCount: Number(row.member_count || 0),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
		role: String(row.user_role) as RoomRole,
	}))

	const requestRows = await db.all(
		`SELECT jr.*, r.room_code, u.username, u.email
		 FROM join_requests jr
		 JOIN rooms r ON r.id = jr.room_id
		 JOIN users u ON u.id = jr.user_id
		 WHERE jr.user_id = ? AND jr.status = 'PENDING' AND r.status != 'DELETED'
		 ORDER BY jr.requested_at DESC`,
		userId,
	)

	const pendingRequests = requestRows.map(mapJoinRequestRow)
	return { memberRooms, pendingRequests }
}

async function validateInvitationIfProvided(
	roomId: string,
	inviteToken?: string,
): Promise<void> {
	if (!inviteToken) return
	const db = getDb()
	const row = await db.get(
		`SELECT * FROM room_invitations
		 WHERE room_id = ? AND token_hash = ?`,
		roomId,
		sha256(inviteToken),
	)

	if (!row || row.revoked_at) {
		throw new RoomServiceError(
			"This invitation link has been revoked or is invalid",
			403,
			"INVITATION_REVOKED",
		)
	}
	if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
		throw new RoomServiceError(
			"This invitation link has expired",
			403,
			"INVITATION_EXPIRED",
		)
	}
}

export async function getRoomAccessStatusForUser(input: {
	roomCodeOrId: string
	userId: string
	inviteToken?: string
}): Promise<{
	room: RoomSummary
	membershipStatus: MemberStatus | "NONE"
	role: RoomRole | null
	latestRequest: JoinRequestInfo | null
}> {
	const room = await getRoomByCodeOrId(input.roomCodeOrId)
	if (!room || room.status === "DELETED") {
		throw new RoomServiceError("Room not found", 404, "ROOM_NOT_FOUND")
	}

	if (input.inviteToken) {
		await validateInvitationIfProvided(room.id, input.inviteToken)
	}

	const db = getDb()
	const memberRow = await db.get(
		"SELECT role, status FROM room_members WHERE room_id = ? AND user_id = ?",
		room.id,
		input.userId,
	)

	const reqRow = await db.get(
		`SELECT jr.*, r.room_code, u.username, u.email
		 FROM join_requests jr
		 JOIN rooms r ON r.id = jr.room_id
		 JOIN users u ON u.id = jr.user_id
		 WHERE jr.room_id = ? AND jr.user_id = ?
		 ORDER BY jr.requested_at DESC
		 LIMIT 1`,
		room.id,
		input.userId,
	)

	return {
		room,
		membershipStatus: memberRow
			? (String(memberRow.status) as MemberStatus)
			: "NONE",
		role: memberRow ? (String(memberRow.role) as RoomRole) : null,
		latestRequest: reqRow ? mapJoinRequestRow(reqRow) : null,
	}
}

export async function createJoinRequest(input: {
	roomCodeOrId: string
	userId: string
	inviteToken?: string
}): Promise<{
	request: JoinRequestInfo
	room: RoomSummary
	adminNotification: NotificationInfo
}> {
	const room = await getRoomByCodeOrId(input.roomCodeOrId)
	if (!room || room.status === "DELETED") {
		throw new RoomServiceError("Invalid room ID", 404, "ROOM_NOT_FOUND")
	}
	if (room.status === "CLOSED") {
		throw new RoomServiceError("This room is currently closed", 403, "ROOM_CLOSED")
	}
	if (!room.allowJoinRequests) {
		throw new RoomServiceError(
			"New join requests are disabled for this room",
			403,
			"JOIN_REQUESTS_DISABLED",
		)
	}

	if (input.inviteToken) {
		await validateInvitationIfProvided(room.id, input.inviteToken)
	}

	const db = getDb()
	const memberRow = await db.get(
		"SELECT status FROM room_members WHERE room_id = ? AND user_id = ?",
		room.id,
		input.userId,
	)

	if (memberRow) {
		const status = String(memberRow.status) as MemberStatus
		if (status === "ACTIVE") {
			throw new RoomServiceError(
				"You are already an approved member of this room",
				409,
				"ALREADY_MEMBER",
			)
		}
		if (status === "REVOKED") {
			throw new RoomServiceError(
				"Your access to this room has been revoked by the administrator",
				403,
				"ACCESS_REVOKED",
			)
		}
	}

	const existingPending = await db.get(
		"SELECT id FROM join_requests WHERE room_id = ? AND user_id = ? AND status = 'PENDING'",
		room.id,
		input.userId,
	)

	if (existingPending) {
		throw new RoomServiceError(
			"You already have a pending access request for this room",
			409,
			"DUPLICATE_PENDING_REQUEST",
		)
	}

	const requestId = crypto.randomUUID()
	const now = new Date().toISOString()

	try {
		await db.run(
			`INSERT INTO join_requests (id, room_id, user_id, status, requested_at)
			 VALUES (?, ?, ?, 'PENDING', ?)`,
			requestId,
			room.id,
			input.userId,
			now,
		)
	} catch (error) {
		const message = error instanceof Error ? error.message : ""
		if (message.includes("UNIQUE") || message.includes("unique")) {
			throw new RoomServiceError(
				"You already have a pending access request for this room",
				409,
				"DUPLICATE_PENDING_REQUEST",
			)
		}
		throw error
	}

	const requestRow = (await db.get(
		`SELECT jr.*, r.room_code, u.username, u.email
		 FROM join_requests jr
		 JOIN rooms r ON r.id = jr.room_id
		 JOIN users u ON u.id = jr.user_id
		 WHERE jr.id = ?`,
		requestId,
	))!

	const request = mapJoinRequestRow(requestRow)

	const adminNotification = await createNotification({
		userId: room.ownerId,
		roomId: room.id,
		type: "JOIN_REQUEST_CREATED",
		message: `${request.username} requested access to ${room.name} (${room.roomCode})`,
		metadata: { requestId, requesterId: input.userId, roomCode: room.roomCode },
	})

	await recordAuditLog({
		actorId: input.userId,
		roomId: room.id,
		action: "JOIN_REQUEST_CREATED",
		targetUserId: input.userId,
		metadata: { requestId, roomCode: room.roomCode },
	})

	return { request, room, adminNotification }
}

export async function reviewJoinRequest(input: {
	roomCodeOrId: string
	requestId: string
	adminUserId: string
	decision: "APPROVED" | "REJECTED"
	role?: "MEMBER" | "MODERATOR"
}): Promise<{
	request: JoinRequestInfo
	member: RoomMemberInfo | null
	requesterNotification: NotificationInfo
}> {
	const membership = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.adminUserId,
		input.decision === "APPROVED" ? "approve_request" : "reject_request",
		true,
	)

	const db = getDb()
	const reqRow = await db.get(
		"SELECT * FROM join_requests WHERE id = ? AND room_id = ?",
		input.requestId,
		membership.roomId,
	)

	if (!reqRow) {
		throw new RoomServiceError("Join request not found", 404, "REQUEST_NOT_FOUND")
	}

	if (String(reqRow.status) !== "PENDING") {
		throw new RoomServiceError(
			"This join request has already been reviewed",
			409,
			"REQUEST_ALREADY_REVIEWED",
		)
	}

	const targetUserId = String(reqRow.user_id)
	const now = new Date().toISOString()
	const assignedRole: RoomRole =
		input.role === "MODERATOR" ? "MODERATOR" : "MEMBER"

	await withTransaction(async (tx) => {
		await tx.run(
			`UPDATE join_requests
			 SET status = ?, reviewed_at = ?, reviewed_by = ?
			 WHERE id = ?`,
			input.decision,
			now,
			input.adminUserId,
			input.requestId,
		)

		if (input.decision === "APPROVED") {
			const existingMember = await tx.get(
				"SELECT id FROM room_members WHERE room_id = ? AND user_id = ?",
				membership.roomId,
				targetUserId,
			)

			if (existingMember) {
				await tx.run(
					`UPDATE room_members
					 SET role = ?, status = 'ACTIVE', updated_at = ?
					 WHERE id = ?`,
					assignedRole,
					now,
					String(existingMember.id),
				)
			} else {
				await tx.run(
					`INSERT INTO room_members (id, room_id, user_id, role, status, joined_at, updated_at)
					 VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)`,
					crypto.randomUUID(),
					membership.roomId,
					targetUserId,
					assignedRole,
					now,
					now,
				)
			}
		}
	})

	const updatedReqRow = (await db.get(
		`SELECT jr.*, r.room_code, u.username, u.email
		 FROM join_requests jr
		 JOIN rooms r ON r.id = jr.room_id
		 JOIN users u ON u.id = jr.user_id
		 WHERE jr.id = ?`,
		input.requestId,
	))!

	const request = mapJoinRequestRow(updatedReqRow)

	let member: RoomMemberInfo | null = null
	if (input.decision === "APPROVED") {
		const allMembers = await getRoomMembers(membership.roomId)
		member =
			allMembers.find(
				(m) => m.userId === targetUserId && m.status === "ACTIVE",
			) || null
	}

	const requesterNotification = await createNotification({
		userId: targetUserId,
		roomId: membership.roomId,
		type:
			input.decision === "APPROVED"
				? "JOIN_REQUEST_APPROVED"
				: "JOIN_REQUEST_REJECTED",
		message:
			input.decision === "APPROVED"
				? `Your request to join ${membership.roomName} (${membership.roomCode}) was approved`
				: `Your request to join ${membership.roomName} (${membership.roomCode}) was rejected`,
		metadata: {
			requestId: input.requestId,
			roomCode: membership.roomCode,
			decision: input.decision,
		},
	})

	await recordAuditLog({
		actorId: input.adminUserId,
		roomId: membership.roomId,
		action:
			input.decision === "APPROVED"
				? "JOIN_REQUEST_APPROVED"
				: "JOIN_REQUEST_REJECTED",
		targetUserId,
		metadata: { requestId: input.requestId, assignedRole },
	})

	return { request, member, requesterNotification }
}

export async function revokePendingOrApprovedRequest(input: {
	roomCodeOrId: string
	requestId: string
	actorUserId: string
}): Promise<JoinRequestInfo> {
	const room = await getRoomByCodeOrId(input.roomCodeOrId)
	if (!room || room.status === "DELETED") {
		throw new RoomServiceError("Room not found", 404, "ROOM_NOT_FOUND")
	}

	const db = getDb()
	const reqRow = await db.get(
		"SELECT * FROM join_requests WHERE id = ? AND room_id = ?",
		input.requestId,
		room.id,
	)

	if (!reqRow) {
		throw new RoomServiceError("Join request not found", 404, "REQUEST_NOT_FOUND")
	}

	const targetUserId = String(reqRow.user_id)
	const isRequesterSelf = targetUserId === input.actorUserId

	if (!isRequesterSelf) {
		await requireActiveRoomAccess(
			room.id,
			input.actorUserId,
			"revoke_access",
			true,
		)
	} else if (String(reqRow.status) !== "PENDING") {
		throw new AuthorizationError(
			"Only pending requests can be cancelled by the requester",
			403,
			"FORBIDDEN_ACTION",
		)
	}

	const now = new Date().toISOString()
	await withTransaction(async (tx) => {
		await tx.run(
			`UPDATE join_requests
			 SET status = 'REVOKED', reviewed_at = ?, reviewed_by = ?
			 WHERE id = ?`,
			now,
			input.actorUserId,
			input.requestId,
		)

		if (!isRequesterSelf) {
			await tx.run(
				`UPDATE room_members
				 SET status = 'REVOKED', updated_at = ?
				 WHERE room_id = ? AND user_id = ? AND role != 'ADMIN'`,
				now,
				room.id,
				targetUserId,
			)
		}
	})

	const updatedRow = (await db.get(
		`SELECT jr.*, r.room_code, u.username, u.email
		 FROM join_requests jr
		 JOIN rooms r ON r.id = jr.room_id
		 JOIN users u ON u.id = jr.user_id
		 WHERE jr.id = ?`,
		input.requestId,
	))!

	await recordAuditLog({
		actorId: input.actorUserId,
		roomId: room.id,
		action: "JOIN_REQUEST_REVOKED",
		targetUserId,
		metadata: { requestId: input.requestId },
	})

	return mapJoinRequestRow(updatedRow)
}

export async function getRoomMembers(roomId: string): Promise<RoomMemberInfo[]> {
	const db = getDb()
	const rows = await db.all(
		`SELECT m.*, u.username, u.email
		 FROM room_members m
		 JOIN users u ON u.id = m.user_id
		 WHERE m.room_id = ?
		 ORDER BY
		   CASE m.role WHEN 'ADMIN' THEN 0 WHEN 'MODERATOR' THEN 1 ELSE 2 END,
		   m.joined_at ASC`,
		roomId,
	)

	return rows.map((row) => ({
		id: String(row.id),
		userId: String(row.user_id),
		username: String(row.username),
		email: String(row.email),
		role: String(row.role) as RoomRole,
		status: String(row.status) as MemberStatus,
		joinedAt: String(row.joined_at),
		updatedAt: String(row.updated_at),
	}))
}

export async function getRoomJoinRequests(
	roomId: string,
): Promise<JoinRequestInfo[]> {
	const db = getDb()
	const rows = await db.all(
		`SELECT jr.*, r.room_code, u.username, u.email
		 FROM join_requests jr
		 JOIN rooms r ON r.id = jr.room_id
		 JOIN users u ON u.id = jr.user_id
		 WHERE jr.room_id = ?
		 ORDER BY jr.requested_at DESC`,
		roomId,
	)

	return rows.map(mapJoinRequestRow)
}

export async function removeOrRevokeMember(input: {
	roomCodeOrId: string
	targetUserId: string
	actorUserId: string
	revokeAccess: boolean
}): Promise<{
	roomId: string
	roomCode: string
	targetUserId: string
	status: MemberStatus
	notification: NotificationInfo
}> {
	const actor = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.actorUserId,
		input.revokeAccess ? "revoke_access" : "remove_member",
		true,
	)

	if (input.targetUserId === input.actorUserId) {
		throw new RoomServiceError(
			"You cannot remove yourself via member management",
			400,
			"CANNOT_REMOVE_SELF",
		)
	}

	const db = getDb()
	const targetRow = await db.get(
		"SELECT * FROM room_members WHERE room_id = ? AND user_id = ?",
		actor.roomId,
		input.targetUserId,
	)

	if (!targetRow) {
		throw new RoomServiceError("Member not found", 404, "MEMBER_NOT_FOUND")
	}

	const targetRole = String(targetRow.role) as RoomRole
	if (targetRole === "ADMIN") {
		throw new AuthorizationError(
			"Room administrator cannot be removed",
			403,
			"CANNOT_REMOVE_ADMIN",
		)
	}
	if (actor.role === "MODERATOR" && targetRole === "MODERATOR") {
		throw new AuthorizationError(
			"Moderators cannot remove other moderators",
			403,
			"FORBIDDEN_ACTION",
		)
	}

	const nextStatus: MemberStatus = input.revokeAccess ? "REVOKED" : "REMOVED"
	const now = new Date().toISOString()

	await withTransaction(async (tx) => {
		await tx.run(
			`UPDATE room_members
			 SET status = ?, updated_at = ?
			 WHERE room_id = ? AND user_id = ?`,
			nextStatus,
			now,
			actor.roomId,
			input.targetUserId,
		)

		await tx.run(
			`UPDATE join_requests
			 SET status = 'REVOKED', reviewed_at = ?, reviewed_by = ?
			 WHERE room_id = ? AND user_id = ? AND status = 'APPROVED'`,
			now,
			input.actorUserId,
			actor.roomId,
			input.targetUserId,
		)
	})

	const notification = await createNotification({
		userId: input.targetUserId,
		roomId: actor.roomId,
		type: input.revokeAccess ? "ACCESS_REVOKED" : "MEMBER_REMOVED",
		message: input.revokeAccess
			? `Your access to ${actor.roomName} (${actor.roomCode}) was revoked`
			: `You were removed from ${actor.roomName} (${actor.roomCode})`,
		metadata: { roomCode: actor.roomCode, status: nextStatus },
	})

	await recordAuditLog({
		actorId: input.actorUserId,
		roomId: actor.roomId,
		action: input.revokeAccess ? "MEMBER_ACCESS_REVOKED" : "MEMBER_REMOVED",
		targetUserId: input.targetUserId,
		metadata: { status: nextStatus },
	})

	return {
		roomId: actor.roomId,
		roomCode: actor.roomCode,
		targetUserId: input.targetUserId,
		status: nextStatus,
		notification,
	}
}

export async function updateMemberRole(input: {
	roomCodeOrId: string
	targetUserId: string
	role: "MEMBER" | "MODERATOR"
	adminUserId: string
}): Promise<{ member: RoomMemberInfo; roomId: string; roomCode: string }> {
	const admin = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.adminUserId,
		"update_member_role",
		true,
	)

	if (input.targetUserId === input.adminUserId) {
		throw new RoomServiceError(
			"Admin cannot demote themselves",
			400,
			"CANNOT_CHANGE_OWN_ROLE",
		)
	}

	const db = getDb()
	const targetRow = await db.get(
		"SELECT * FROM room_members WHERE room_id = ? AND user_id = ? AND status = 'ACTIVE'",
		admin.roomId,
		input.targetUserId,
	)

	if (!targetRow) {
		throw new RoomServiceError("Active member not found", 404, "MEMBER_NOT_FOUND")
	}

	if (String(targetRow.role) === "ADMIN") {
		throw new AuthorizationError(
			"Cannot change administrator role",
			403,
			"FORBIDDEN_ACTION",
		)
	}

	const now = new Date().toISOString()
	await db.run(
		"UPDATE room_members SET role = ?, updated_at = ? WHERE id = ?",
		input.role,
		now,
		String(targetRow.id),
	)

	await recordAuditLog({
		actorId: input.adminUserId,
		roomId: admin.roomId,
		action: "MEMBER_ROLE_UPDATED",
		targetUserId: input.targetUserId,
		metadata: { previousRole: String(targetRow.role), newRole: input.role },
	})

	const members = await getRoomMembers(admin.roomId)
	const updated = members.find((m) => m.userId === input.targetUserId)!

	return { member: updated, roomId: admin.roomId, roomCode: admin.roomCode }
}

export async function updateRoomSettings(input: {
	roomCodeOrId: string
	adminUserId: string
	name?: string
	status?: "ACTIVE" | "CLOSED"
	allowJoinRequests?: boolean
}): Promise<RoomSummary> {
	const admin = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.adminUserId,
		"update_room_settings",
		true,
	)

	const updates: string[] = []
	const params: unknown[] = []
	const metadata: Record<string, unknown> = {}

	if (input.name !== undefined) {
		const trimmed = input.name.trim()
		if (trimmed.length < 3 || trimmed.length > 80) {
			throw new RoomServiceError(
				"Room name must be between 3 and 80 characters",
				400,
				"INVALID_ROOM_NAME",
			)
		}
		updates.push("name = ?")
		params.push(trimmed)
		metadata.name = trimmed
	}

	if (input.status !== undefined) {
		updates.push("status = ?")
		params.push(input.status)
		metadata.status = input.status
	}

	if (input.allowJoinRequests !== undefined) {
		updates.push("allow_join_requests = ?")
		params.push(input.allowJoinRequests ? 1 : 0)
		metadata.allowJoinRequests = input.allowJoinRequests
	}

	if (updates.length === 0) {
		return (await getRoomByCodeOrId(admin.roomId))!
	}

	const now = new Date().toISOString()
	updates.push("updated_at = ?")
	params.push(now, admin.roomId)

	const db = getDb()
	await db.run(`UPDATE rooms SET ${updates.join(", ")} WHERE id = ?`, ...params)

	const action =
		input.status === "CLOSED"
			? "ROOM_CLOSED"
			: input.status === "ACTIVE" && admin.roomStatus === "CLOSED"
				? "ROOM_REOPENED"
				: "ROOM_UPDATED"

	await recordAuditLog({
		actorId: input.adminUserId,
		roomId: admin.roomId,
		action,
		metadata,
	})

	return (await getRoomByCodeOrId(admin.roomId))!
}

export async function regenerateRoomInvitation(input: {
	roomCodeOrId: string
	adminUserId: string
}): Promise<{
	invitationToken: string
	invitation: InvitationInfo
	roomId: string
	roomCode: string
}> {
	const admin = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.adminUserId,
		"manage_invitations",
		true,
	)

	const now = new Date().toISOString()
	const result = await withTransaction(async (tx) => {
		await tx.run(
			`UPDATE room_invitations
			 SET revoked_at = COALESCE(revoked_at, ?)
			 WHERE room_id = ? AND revoked_at IS NULL`,
			now,
			admin.roomId,
		)

		return createInvitationRecord(admin.roomId, input.adminUserId, 72, tx)
	})

	await recordAuditLog({
		actorId: input.adminUserId,
		roomId: admin.roomId,
		action: "INVITATION_REGENERATED",
	})

	return {
		invitationToken: result.token,
		invitation: result.invitation,
		roomId: admin.roomId,
		roomCode: admin.roomCode,
	}
}

export async function revokeAllRoomInvitations(input: {
	roomCodeOrId: string
	adminUserId: string
}): Promise<{ roomId: string; roomCode: string }> {
	const admin = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.adminUserId,
		"manage_invitations",
		true,
	)

	const now = new Date().toISOString()
	const db = getDb()
	await db.run(
		`UPDATE room_invitations
		 SET revoked_at = COALESCE(revoked_at, ?)
		 WHERE room_id = ? AND revoked_at IS NULL`,
		now,
		admin.roomId,
	)

	await recordAuditLog({
		actorId: input.adminUserId,
		roomId: admin.roomId,
		action: "INVITATIONS_REVOKED",
	})

	return { roomId: admin.roomId, roomCode: admin.roomCode }
}

export async function deleteRoom(input: {
	roomCodeOrId: string
	adminUserId: string
}): Promise<{ roomId: string; roomCode: string }> {
	const admin = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.adminUserId,
		"delete_room",
		true,
	)

	const now = new Date().toISOString()
	await withTransaction(async (tx) => {
		await tx.run(
			`UPDATE rooms
			 SET status = 'DELETED', allow_join_requests = 0, updated_at = ?
			 WHERE id = ?`,
			now,
			admin.roomId,
		)

		await tx.run(
			`UPDATE room_invitations
			 SET revoked_at = COALESCE(revoked_at, ?)
			 WHERE room_id = ? AND revoked_at IS NULL`,
			now,
			admin.roomId,
		)

		await tx.run(
			`UPDATE join_requests
			 SET status = 'REVOKED', reviewed_at = ?, reviewed_by = ?
			 WHERE room_id = ? AND status = 'PENDING'`,
			now,
			input.adminUserId,
			admin.roomId,
		)
	})

	await recordAuditLog({
		actorId: input.adminUserId,
		roomId: admin.roomId,
		action: "ROOM_DELETED",
		metadata: { roomCode: admin.roomCode },
	})

	return { roomId: admin.roomId, roomCode: admin.roomCode }
}

export async function getRoomInvitations(
	roomId: string,
): Promise<InvitationInfo[]> {
	const db = getDb()
	const rows = await db.all(
		`SELECT id, room_id, expires_at, revoked_at, created_at
		 FROM room_invitations
		 WHERE room_id = ?
		 ORDER BY created_at DESC
		 LIMIT 20`,
		roomId,
	)

	return rows.map((row) => ({
		id: String(row.id),
		roomId: String(row.room_id),
		expiresAt: String(row.expires_at),
		revokedAt: row.revoked_at ? String(row.revoked_at) : null,
		createdAt: String(row.created_at),
	}))
}

export async function getRoomFileStructure(
	roomId: string,
): Promise<FileSystemItem> {
	const db = getDb()
	const row = await db.get(
		"SELECT file_structure_json FROM rooms WHERE id = ?",
		roomId,
	)
	if (!row || !row.file_structure_json) {
		return createInitialFileStructure()
	}
	return JSON.parse(String(row.file_structure_json)) as FileSystemItem
}

export async function saveRoomFileStructure(
	roomId: string,
	structure: FileSystemItem,
): Promise<void> {
	const db = getDb()
	await db.run(
		"UPDATE rooms SET file_structure_json = ?, updated_at = ? WHERE id = ?",
		JSON.stringify(structure),
		new Date().toISOString(),
		roomId,
	)
}

export async function loadRoomYjsState(
	documentId: string,
): Promise<Uint8Array | null> {
	const db = getDb()
	const row = await db.get(
		"SELECT yjs_state FROM room_documents WHERE document_id = ?",
		documentId,
	)
	if (!row || !row.yjs_state) return null
	const raw = row.yjs_state
	if (raw instanceof Uint8Array) return raw
	if (Buffer.isBuffer(raw)) return new Uint8Array(raw)
	return null
}

export async function saveRoomYjsState(
	documentId: string,
	roomId: string,
	fileId: string,
	state: Uint8Array,
): Promise<void> {
	const db = getDb()
	await db.run(
		`INSERT INTO room_documents (document_id, room_id, file_id, yjs_state, updated_at)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(document_id) DO UPDATE SET
		   yjs_state = excluded.yjs_state,
		   updated_at = excluded.updated_at`,
		documentId,
		roomId,
		fileId,
		Buffer.from(state),
		new Date().toISOString(),
	)
}

export async function deleteRoomYjsState(documentId: string): Promise<void> {
	const db = getDb()
	await db.run(
		"DELETE FROM room_documents WHERE document_id = ?",
		documentId,
	)
}

export async function getRoomDrawingSnapshot(
	roomId: string,
): Promise<unknown | null> {
	const db = getDb()
	const row = await db.get(
		"SELECT drawing_snapshot_json FROM rooms WHERE id = ?",
		roomId,
	)
	if (!row || !row.drawing_snapshot_json) return null
	return JSON.parse(String(row.drawing_snapshot_json))
}

export async function saveRoomDrawingSnapshot(
	roomId: string,
	snapshot: unknown,
): Promise<void> {
	const db = getDb()
	await db.run(
		"UPDATE rooms SET drawing_snapshot_json = ?, updated_at = ? WHERE id = ?",
		JSON.stringify(snapshot),
		new Date().toISOString(),
		roomId,
	)
}

export async function saveChatMessage(input: {
	id: string
	roomId: string
	userId: string
	username: string
	message: string
	createdAt: string
}): Promise<PersistedChatMessage> {
	const db = getDb()
	await db.run(
		`INSERT INTO chat_messages (id, room_id, user_id, username, message, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		input.id,
		input.roomId,
		input.userId,
		input.username,
		input.message,
		input.createdAt,
	)

	return {
		id: input.id,
		roomId: input.roomId,
		userId: input.userId,
		username: input.username,
		message: input.message,
		timestamp: input.createdAt,
		deletedAt: null,
	}
}

export async function getRoomChatHistory(
	roomId: string,
	limit = 200,
): Promise<PersistedChatMessage[]> {
	const db = getDb()
	const rows = await db.all(
		`SELECT id, room_id, user_id, username, message, deleted_at, created_at
		 FROM chat_messages
		 WHERE room_id = ? AND deleted_at IS NULL
		 ORDER BY created_at ASC
		 LIMIT ?`,
		roomId,
		limit,
	)

	return rows.map((row) => ({
		id: String(row.id),
		roomId: String(row.room_id),
		userId: String(row.user_id),
		username: String(row.username),
		message: String(row.message),
		timestamp: String(row.created_at),
		deletedAt: row.deleted_at ? String(row.deleted_at) : null,
	}))
}

export async function deleteChatMessage(input: {
	roomCodeOrId: string
	messageId: string
	actorUserId: string
}): Promise<{ roomId: string; roomCode: string; messageId: string }> {
	const actor = await requireActiveRoomAccess(
		input.roomCodeOrId,
		input.actorUserId,
		"delete_chat_message",
	)

	const db = getDb()
	const row = await db.get(
		"SELECT id FROM chat_messages WHERE id = ? AND room_id = ? AND deleted_at IS NULL",
		input.messageId,
		actor.roomId,
	)

	if (!row) {
		throw new RoomServiceError("Message not found", 404, "MESSAGE_NOT_FOUND")
	}

	await db.run(
		"UPDATE chat_messages SET deleted_at = ?, deleted_by = ? WHERE id = ?",
		new Date().toISOString(),
		input.actorUserId,
		input.messageId,
	)

	await recordAuditLog({
		actorId: input.actorUserId,
		roomId: actor.roomId,
		action: "CHAT_MESSAGE_DELETED",
		metadata: { messageId: input.messageId },
	})

	return {
		roomId: actor.roomId,
		roomCode: actor.roomCode,
		messageId: input.messageId,
	}
}

export async function listUserNotifications(
	userId: string,
	limit = 50,
): Promise<NotificationInfo[]> {
	const db = getDb()
	const rows = await db.all(
		`SELECT * FROM notifications
		 WHERE user_id = ?
		 ORDER BY created_at DESC
		 LIMIT ?`,
		userId,
		limit,
	)

	return rows.map((row) => ({
		id: String(row.id),
		userId: String(row.user_id),
		roomId: row.room_id ? String(row.room_id) : null,
		type: String(row.type),
		message: String(row.message),
		metadata: row.metadata_json
			? (JSON.parse(String(row.metadata_json)) as Record<string, unknown>)
			: null,
		isRead: Number(row.is_read) === 1,
		createdAt: String(row.created_at),
	}))
}

export async function markNotificationsRead(userId: string): Promise<void> {
	const db = getDb()
	await db.run("UPDATE notifications SET is_read = 1 WHERE user_id = ?", userId)
}

function mapJoinRequestRow(row: Record<string, unknown>): JoinRequestInfo {
	return {
		id: String(row.id),
		roomId: String(row.room_id),
		roomCode: String(row.room_code),
		userId: String(row.user_id),
		username: String(row.username),
		email: String(row.email),
		status: String(row.status) as JoinRequestInfo["status"],
		requestedAt: String(row.requested_at),
		reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
		reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
	}
}
