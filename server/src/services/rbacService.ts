import { getDb } from "../db/database"

export type RoomRole = "ADMIN" | "MODERATOR" | "MEMBER"
export type MemberStatus = "ACTIVE" | "REMOVED" | "REVOKED"
export type RoomStatus = "ACTIVE" | "CLOSED" | "DELETED"

export type RoomPermission =
	| "view_room"
	| "view_members"
	| "edit_workspace"
	| "execute_code"
	| "send_chat"
	| "draw_whiteboard"
	| "delete_chat_message"
	| "remove_member"
	| "approve_request"
	| "reject_request"
	| "revoke_access"
	| "update_member_role"
	| "update_room_settings"
	| "manage_invitations"
	| "view_audit_logs"
	| "delete_room"

const ROLE_PERMISSIONS: Record<RoomRole, ReadonlySet<RoomPermission>> = {
	ADMIN: new Set<RoomPermission>([
		"view_room",
		"view_members",
		"edit_workspace",
		"execute_code",
		"send_chat",
		"draw_whiteboard",
		"delete_chat_message",
		"remove_member",
		"approve_request",
		"reject_request",
		"revoke_access",
		"update_member_role",
		"update_room_settings",
		"manage_invitations",
		"view_audit_logs",
		"delete_room",
	]),
	MODERATOR: new Set<RoomPermission>([
		"view_room",
		"view_members",
		"edit_workspace",
		"execute_code",
		"send_chat",
		"draw_whiteboard",
		"delete_chat_message",
		"remove_member",
	]),
	MEMBER: new Set<RoomPermission>([
		"view_room",
		"view_members",
		"edit_workspace",
		"execute_code",
		"send_chat",
		"draw_whiteboard",
	]),
}

export function hasRoomPermission(
	role: RoomRole,
	permission: RoomPermission,
): boolean {
	return ROLE_PERMISSIONS[role].has(permission)
}

export class AuthorizationError extends Error {
	constructor(
		message: string,
		public readonly statusCode: number,
		public readonly code: string,
	) {
		super(message)
		this.name = "AuthorizationError"
	}
}

export interface AuthorizedRoomMembership {
	roomId: string
	roomCode: string
	roomName: string
	ownerId: string
	roomStatus: RoomStatus
	allowJoinRequests: boolean
	memberId: string
	userId: string
	role: RoomRole
	memberStatus: MemberStatus
}

export async function getRoomAndMembership(
	roomCodeOrId: string,
	userId: string,
): Promise<AuthorizedRoomMembership | null> {
	const db = getDb()
	const normalized = roomCodeOrId.trim()
	const row = await db.get(
		`SELECT
			r.id AS room_id,
			r.room_code,
			r.name AS room_name,
			r.owner_id,
			r.status AS room_status,
			r.allow_join_requests,
			m.id AS member_id,
			m.role,
			m.status AS member_status
		FROM rooms r
		JOIN room_members m ON m.room_id = r.id
		WHERE (r.id = ? OR UPPER(r.room_code) = UPPER(?))
		  AND m.user_id = ?`,
		normalized,
		normalized,
		userId,
	)

	if (!row) return null

	return {
		roomId: String(row.room_id),
		roomCode: String(row.room_code),
		roomName: String(row.room_name),
		ownerId: String(row.owner_id),
		roomStatus: String(row.room_status) as RoomStatus,
		allowJoinRequests: Number(row.allow_join_requests) === 1,
		memberId: String(row.member_id),
		userId,
		role: String(row.role) as RoomRole,
		memberStatus: String(row.member_status) as MemberStatus,
	}
}

export async function requireActiveRoomAccess(
	roomCodeOrId: string,
	userId: string,
	permission?: RoomPermission,
	allowClosedForAdmin = false,
): Promise<AuthorizedRoomMembership> {
	const membership = await getRoomAndMembership(roomCodeOrId, userId)
	if (!membership) {
		throw new AuthorizationError(
			"You do not have access to this room",
			403,
			"ACCESS_DENIED",
		)
	}

	if (membership.roomStatus === "DELETED") {
		throw new AuthorizationError(
			"This room has been deleted",
			404,
			"ROOM_DELETED",
		)
	}

	if (membership.memberStatus === "REVOKED") {
		throw new AuthorizationError(
			"Your access to this room was revoked",
			403,
			"ACCESS_REVOKED",
		)
	}

	if (membership.memberStatus !== "ACTIVE") {
		throw new AuthorizationError(
			"Your membership is no longer active in this room",
			403,
			"ACCESS_REMOVED",
		)
	}

	if (
		membership.roomStatus === "CLOSED" &&
		!(allowClosedForAdmin && membership.role === "ADMIN")
	) {
		throw new AuthorizationError(
			"This room is currently closed",
			403,
			"ROOM_CLOSED",
		)
	}

	if (permission && !hasRoomPermission(membership.role, permission)) {
		throw new AuthorizationError(
			"You do not have permission to perform this action",
			403,
			"FORBIDDEN_ACTION",
		)
	}

	return membership
}
