export type RoomRole = "ADMIN" | "MODERATOR" | "MEMBER"
export type RoomStatus = "ACTIVE" | "CLOSED" | "DELETED"
export type JoinRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "REVOKED"

export interface AuthUser {
    id: string
    username: string
    email: string
    emailVerified: boolean
    createdAt: string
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
    role?: RoomRole
}

export interface RoomMemberInfo {
    id: string
    userId: string
    username: string
    email: string
    role: RoomRole
    status: "ACTIVE" | "REMOVED" | "REVOKED"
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
    status: JoinRequestStatus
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

export interface AuditLogEntry {
    id: string
    actorId: string | null
    actorUsername: string | null
    roomId: string | null
    action: string
    targetUserId: string | null
    targetUsername: string | null
    metadata: Record<string, unknown> | null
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
