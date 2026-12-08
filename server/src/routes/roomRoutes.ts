import { Router } from "express"
import { z } from "zod"
import {
	AuthenticatedRequest,
	requireAuth,
} from "../middleware/authMiddleware"
import { RoomRealtimeHub } from "../realtime/socketServer"
import { getRoomAuditLogs } from "../services/auditService"
import { requireActiveRoomAccess } from "../services/rbacService"
import {
	createJoinRequest,
	createRoom,
	deleteChatMessage,
	deleteRoom,
	getRoomAccessStatusForUser,
	getRoomInvitations,
	getRoomJoinRequests,
	getRoomMembers,
	listRoomsForUser,
	listUserNotifications,
	markNotificationsRead,
	regenerateRoomInvitation,
	removeOrRevokeMember,
	reviewJoinRequest,
	revokeAllRoomInvitations,
	revokePendingOrApprovedRequest,
	updateMemberRole,
	updateRoomSettings,
} from "../services/roomService"
import { SocketEvent } from "../types/socket"

export function createRoomRouter(getHub: () => RoomRealtimeHub | null): Router {
	const router = Router()
	router.use(requireAuth)

	const createRoomSchema = z.object({
		name: z
			.string()
			.trim()
			.min(3, "Room name must be at least 3 characters")
			.max(80, "Room name must be at most 80 characters"),
	})

	const joinRequestSchema = z.object({
		inviteToken: z.string().trim().max(256).optional(),
	})

	const approveSchema = z.object({
		role: z.enum(["MEMBER", "MODERATOR"]).optional().default("MEMBER"),
	})

	const updateSettingsSchema = z.object({
		name: z.string().trim().min(3).max(80).optional(),
		status: z.enum(["ACTIVE", "CLOSED"]).optional(),
		allowJoinRequests: z.boolean().optional(),
	})

	const updateRoleSchema = z.object({
		role: z.enum(["MEMBER", "MODERATOR"]),
	})

	router.get("/rooms", async (req: AuthenticatedRequest, res, next) => {
		try {
			const data = await listRoomsForUser(req.authUser!.id)
			res.status(200).json(data)
		} catch (error) {
			next(error)
		}
	})

	router.post("/rooms", async (req: AuthenticatedRequest, res, next) => {
		try {
			const parsed = createRoomSchema.safeParse(req.body)
			if (!parsed.success) {
				res.status(400).json({
					error: parsed.error.issues[0]?.message || "Invalid room name",
					code: "VALIDATION_ERROR",
				})
				return
			}

			const created = await createRoom({
				ownerId: req.authUser!.id,
				name: parsed.data.name,
			})

			getHub()?.emitToUser(
				req.authUser!.id,
				SocketEvent.ROOM_CREATED,
				{ room: created.room },
			)

			res.status(201).json(created)
		} catch (error) {
			next(error)
		}
	})

	router.get("/rooms/:roomCode", async (req: AuthenticatedRequest, res, next) => {
		try {
			const inviteToken =
				typeof req.query.invite === "string" ? req.query.invite : undefined
			const status = await getRoomAccessStatusForUser({
				roomCodeOrId: req.params.roomCode,
				userId: req.authUser!.id,
				inviteToken,
			})

			if (status.membershipStatus === "ACTIVE") {
				const allMembers = await getRoomMembers(status.room.id)
				const members = allMembers.filter((m) => m.status === "ACTIVE")
				res.status(200).json({ ...status, members })
				return
			}

			res.status(200).json(status)
		} catch (error) {
			next(error)
		}
	})

	router.get(
		"/rooms/:roomCode/dashboard",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const admin = await requireActiveRoomAccess(
					req.params.roomCode,
					req.authUser!.id,
					"view_audit_logs",
					true,
				)

				const [status, members, joinRequests, invitations, auditLogs] =
					await Promise.all([
						getRoomAccessStatusForUser({
							roomCodeOrId: admin.roomId,
							userId: req.authUser!.id,
						}),
						getRoomMembers(admin.roomId),
						getRoomJoinRequests(admin.roomId),
						getRoomInvitations(admin.roomId),
						getRoomAuditLogs(admin.roomId, 150),
					])

				res.status(200).json({
					room: status.room,
					role: admin.role,
					members,
					joinRequests,
					invitations,
					auditLogs,
				})
			} catch (error) {
				next(error)
			}
		},
	)

	router.get(
		"/rooms/:roomCode/members",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const member = await requireActiveRoomAccess(
					req.params.roomCode,
					req.authUser!.id,
					"view_members",
					true,
				)
				const members = await getRoomMembers(member.roomId)
				res.status(200).json({
					members: members.filter((m) => m.status === "ACTIVE"),
				})
			} catch (error) {
				next(error)
			}
		},
	)

	router.post(
		"/rooms/:roomCode/join-requests",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const parsed = joinRequestSchema.safeParse(req.body || {})
				if (!parsed.success) {
					res.status(400).json({
						error: "Invalid request payload",
						code: "VALIDATION_ERROR",
					})
					return
				}

				const created = await createJoinRequest({
					roomCodeOrId: req.params.roomCode,
					userId: req.authUser!.id,
					inviteToken: parsed.data.inviteToken,
				})

				const hub = getHub()
				hub?.emitToUser(
					created.room.ownerId,
					SocketEvent.JOIN_REQUEST_CREATED,
					{ request: created.request },
				)
				hub?.emitToUser(
					created.room.ownerId,
					SocketEvent.NOTIFICATION,
					created.adminNotification,
				)

				res.status(201).json({
					request: created.request,
					room: created.room,
				})
			} catch (error) {
				next(error)
			}
		},
	)

	router.post(
		"/rooms/:roomCode/join-requests/:requestId/approve",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const parsed = approveSchema.safeParse(req.body || {})
				if (!parsed.success) {
					res.status(400).json({
						error: "Invalid role assignment",
						code: "VALIDATION_ERROR",
					})
					return
				}

				const result = await reviewJoinRequest({
					roomCodeOrId: req.params.roomCode,
					requestId: req.params.requestId,
					adminUserId: req.authUser!.id,
					decision: "APPROVED",
					role: parsed.data.role,
				})

				const hub = getHub()
				hub?.emitToUser(
					result.request.userId,
					SocketEvent.JOIN_REQUEST_APPROVED,
					{
						request: result.request,
						member: result.member,
					},
				)
				hub?.emitToUser(
					result.request.userId,
					SocketEvent.NOTIFICATION,
					result.requesterNotification,
				)
				hub?.emitToRoom(result.request.roomId, SocketEvent.MEMBER_JOINED, {
					member: result.member,
				})

				res.status(200).json(result)
			} catch (error) {
				next(error)
			}
		},
	)

	router.post(
		"/rooms/:roomCode/join-requests/:requestId/reject",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const result = await reviewJoinRequest({
					roomCodeOrId: req.params.roomCode,
					requestId: req.params.requestId,
					adminUserId: req.authUser!.id,
					decision: "REJECTED",
				})

				const hub = getHub()
				hub?.emitToUser(
					result.request.userId,
					SocketEvent.JOIN_REQUEST_REJECTED,
					{ request: result.request },
				)
				hub?.emitToUser(
					result.request.userId,
					SocketEvent.NOTIFICATION,
					result.requesterNotification,
				)

				res.status(200).json(result)
			} catch (error) {
				next(error)
			}
		},
	)

	router.post(
		"/rooms/:roomCode/join-requests/:requestId/revoke",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const request = await revokePendingOrApprovedRequest({
					roomCodeOrId: req.params.roomCode,
					requestId: req.params.requestId,
					actorUserId: req.authUser!.id,
				})

				const hub = getHub()
				hub?.emitToUser(request.userId, SocketEvent.JOIN_REQUEST_REVOKED, {
					request,
				})
				hub?.evictUserFromRoom(
					request.roomId,
					request.userId,
					SocketEvent.MEMBER_REMOVED,
					{ roomCode: request.roomCode, status: "REVOKED" },
				)

				res.status(200).json({ request })
			} catch (error) {
				next(error)
			}
		},
	)

	router.delete(
		"/rooms/:roomCode/members/:userId",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const revokeAccess = req.query.revoke === "true"
				const result = await removeOrRevokeMember({
					roomCodeOrId: req.params.roomCode,
					targetUserId: req.params.userId,
					actorUserId: req.authUser!.id,
					revokeAccess,
				})

				const hub = getHub()
				hub?.evictUserFromRoom(
					result.roomId,
					result.targetUserId,
					SocketEvent.MEMBER_REMOVED,
					{
						roomCode: result.roomCode,
						userId: result.targetUserId,
						status: result.status,
					},
				)
				hub?.emitToRoom(result.roomId, SocketEvent.MEMBER_REMOVED, {
					roomCode: result.roomCode,
					userId: result.targetUserId,
					status: result.status,
				})
				hub?.emitToUser(
					result.targetUserId,
					SocketEvent.NOTIFICATION,
					result.notification,
				)

				res.status(200).json(result)
			} catch (error) {
				next(error)
			}
		},
	)

	router.patch(
		"/rooms/:roomCode/members/:userId/role",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const parsed = updateRoleSchema.safeParse(req.body)
				if (!parsed.success) {
					res.status(400).json({
						error: "Invalid role",
						code: "VALIDATION_ERROR",
					})
					return
				}

				const updated = await updateMemberRole({
					roomCodeOrId: req.params.roomCode,
					targetUserId: req.params.userId,
					role: parsed.data.role,
					adminUserId: req.authUser!.id,
				})

				const hub = getHub()
				hub?.emitToRoom(updated.roomId, SocketEvent.MEMBER_ROLE_UPDATED, {
					member: updated.member,
				})
				hub?.emitToUser(
					updated.member.userId,
					SocketEvent.MEMBER_ROLE_UPDATED,
					{ member: updated.member },
				)

				res.status(200).json(updated)
			} catch (error) {
				next(error)
			}
		},
	)

	router.patch("/rooms/:roomCode", async (req: AuthenticatedRequest, res, next) => {
		try {
			const parsed = updateSettingsSchema.safeParse(req.body)
			if (!parsed.success) {
				res.status(400).json({
					error: parsed.error.issues[0]?.message || "Invalid room settings",
					code: "VALIDATION_ERROR",
				})
				return
			}

			const prevRoom = await requireActiveRoomAccess(
				req.params.roomCode,
				req.authUser!.id,
				"update_room_settings",
				true,
			)

			const room = await updateRoomSettings({
				roomCodeOrId: req.params.roomCode,
				adminUserId: req.authUser!.id,
				...parsed.data,
			})

			const hub = getHub()
			if (room.status === "CLOSED" && prevRoom.roomStatus !== "CLOSED") {
				hub?.closeRoomRealtime(room.id, SocketEvent.ROOM_CLOSED, { room })
			} else if (
				room.status === "ACTIVE" &&
				prevRoom.roomStatus === "CLOSED"
			) {
				hub?.emitToRoom(room.id, SocketEvent.ROOM_REOPENED, { room })
			}
			hub?.emitToRoom(room.id, SocketEvent.ROOM_UPDATED, { room })

			res.status(200).json({ room })
		} catch (error) {
			next(error)
		}
	})

	router.post(
		"/rooms/:roomCode/invitations/regenerate",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const result = await regenerateRoomInvitation({
					roomCodeOrId: req.params.roomCode,
					adminUserId: req.authUser!.id,
				})
				res.status(200).json(result)
			} catch (error) {
				next(error)
			}
		},
	)

	router.post(
		"/rooms/:roomCode/invitations/revoke",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const result = await revokeAllRoomInvitations({
					roomCodeOrId: req.params.roomCode,
					adminUserId: req.authUser!.id,
				})
				res.status(200).json(result)
			} catch (error) {
				next(error)
			}
		},
	)

	router.delete(
		"/rooms/:roomCode",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const deleted = await deleteRoom({
					roomCodeOrId: req.params.roomCode,
					adminUserId: req.authUser!.id,
				})

				getHub()?.closeRoomRealtime(deleted.roomId, SocketEvent.ROOM_DELETED, {
					roomId: deleted.roomId,
					roomCode: deleted.roomCode,
				})

				res.status(200).json({ deleted: true, ...deleted })
			} catch (error) {
				next(error)
			}
		},
	)

	router.delete(
		"/rooms/:roomCode/messages/:messageId",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				const deleted = await deleteChatMessage({
					roomCodeOrId: req.params.roomCode,
					messageId: req.params.messageId,
					actorUserId: req.authUser!.id,
				})
				getHub()?.emitToRoom(deleted.roomId, SocketEvent.MESSAGE_DELETED, {
					messageId: deleted.messageId,
				})
				res.status(200).json(deleted)
			} catch (error) {
				next(error)
			}
		},
	)

	router.get("/notifications", async (req: AuthenticatedRequest, res, next) => {
		try {
			const notifications = await listUserNotifications(req.authUser!.id)
			res.status(200).json({ notifications })
		} catch (error) {
			next(error)
		}
	})

	router.post(
		"/notifications/read",
		async (req: AuthenticatedRequest, res, next) => {
			try {
				await markNotificationsRead(req.authUser!.id)
				res.status(200).json({ ok: true })
			} catch (error) {
				next(error)
			}
		},
	)

	return router
}
