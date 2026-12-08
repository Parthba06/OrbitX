import crypto from "crypto"
import { getDb } from "../db/database"

const SENSITIVE_KEY_PATTERN = /(password|token|secret|hash|cookie|authorization)/i

function sanitizeMetadata(
	metadata?: Record<string, unknown>,
): Record<string, unknown> | null {
	if (!metadata) return null
	const sanitized: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(metadata)) {
		if (SENSITIVE_KEY_PATTERN.test(key)) continue
		if (value && typeof value === "object" && !Array.isArray(value)) {
			sanitized[key] = sanitizeMetadata(value as Record<string, unknown>)
		} else {
			sanitized[key] = value
		}
	}
	return sanitized
}

export interface RecordAuditInput {
	actorId?: string | null
	roomId?: string | null
	action: string
	targetUserId?: string | null
	metadata?: Record<string, unknown>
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

export async function recordAuditLog(input: RecordAuditInput): Promise<void> {
	const db = getDb()
	const id = crypto.randomUUID()
	const sanitized = sanitizeMetadata(input.metadata)
	const metadataJson = sanitized ? JSON.stringify(sanitized) : null
	const now = new Date().toISOString()

	await db.run(
		`INSERT INTO audit_logs (id, actor_id, room_id, action, target_user_id, metadata_json, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		id,
		input.actorId ?? null,
		input.roomId ?? null,
		input.action,
		input.targetUserId ?? null,
		metadataJson,
		now,
	)
}

export async function getRoomAuditLogs(
	roomId: string,
	limit = 100,
): Promise<AuditLogEntry[]> {
	const db = getDb()
	const safeLimit = Math.max(1, Math.min(250, limit))
	const rows = await db.all(
		`SELECT
			a.id,
			a.actor_id,
			actor.username AS actor_username,
			a.room_id,
			a.action,
			a.target_user_id,
			target.username AS target_username,
			a.metadata_json,
			a.created_at
		FROM audit_logs a
		LEFT JOIN users actor ON actor.id = a.actor_id
		LEFT JOIN users target ON target.id = a.target_user_id
		WHERE a.room_id = ?
		ORDER BY a.created_at DESC
		LIMIT ?`,
		roomId,
		safeLimit,
	)

	return rows.map((row) => ({
		id: String(row.id),
		actorId: row.actor_id ? String(row.actor_id) : null,
		actorUsername: row.actor_username ? String(row.actor_username) : null,
		roomId: row.room_id ? String(row.room_id) : null,
		action: String(row.action),
		targetUserId: row.target_user_id ? String(row.target_user_id) : null,
		targetUsername: row.target_username ? String(row.target_username) : null,
		metadata: row.metadata_json
			? (JSON.parse(String(row.metadata_json)) as Record<string, unknown>)
			: null,
		createdAt: String(row.created_at),
	}))
}
