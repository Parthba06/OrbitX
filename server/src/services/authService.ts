import bcrypt from "bcryptjs"
import crypto from "crypto"
import jwt, { SignOptions } from "jsonwebtoken"
import { env } from "../config/env"
import { DbClient, getDb, withTransaction } from "../db/database"
import { recordAuditLog } from "./auditService"

const BCRYPT_ROUNDS = env.NODE_ENV === "test" ? 8 : 12
const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_MINUTES = 15

export interface PublicUser {
	id: string
	username: string
	email: string
	emailVerified: boolean
	createdAt: string
}

export interface AccessTokenClaims {
	sub: string
	username: string
	email: string
	jti: string
	type: "access"
	iat?: number
	exp?: number
}

export class AuthError extends Error {
	constructor(
		message: string,
		public readonly statusCode: number,
		public readonly code: string,
	) {
		super(message)
		this.name = "AuthError"
	}
}

export function sha256(value: string): string {
	return crypto.createHash("sha256").update(value).digest("hex")
}

function mapPublicUser(row: Record<string, unknown>): PublicUser {
	return {
		id: String(row.id),
		username: String(row.username),
		email: String(row.email),
		emailVerified: Number(row.email_verified) === 1,
		createdAt: String(row.created_at),
	}
}

function issueAccessToken(user: PublicUser): { token: string; jti: string; expIso: string } {
	const jti = crypto.randomUUID()
	const payload: AccessTokenClaims = {
		sub: user.id,
		username: user.username,
		email: user.email,
		jti,
		type: "access",
	}
	const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
		expiresIn: env.ACCESS_TOKEN_TTL as SignOptions["expiresIn"],
		algorithm: "HS256",
	})
	const decoded = jwt.decode(token) as jwt.JwtPayload | null
	const expIso =
		decoded && typeof decoded.exp === "number"
			? new Date(decoded.exp * 1000).toISOString()
			: new Date(Date.now() + 15 * 60 * 1000).toISOString()

	return { token, jti, expIso }
}

async function createRefreshTokenRecord(
	userId: string,
	familyId?: string,
	tx?: DbClient,
): Promise<{ rawRefreshToken: string; tokenId: string; familyId: string }> {
	const db = tx || getDb()
	const tokenId = crypto.randomUUID()
	const rawRefreshToken = crypto.randomBytes(48).toString("hex")
	const tokenHash = sha256(rawRefreshToken)
	const resolvedFamilyId = familyId || crypto.randomUUID()
	const now = new Date()
	const expiresAt = new Date(
		now.getTime() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
	).toISOString()

	await db.run(
		`INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		tokenId,
		userId,
		tokenHash,
		resolvedFamilyId,
		expiresAt,
		now.toISOString(),
	)

	return { rawRefreshToken, tokenId, familyId: resolvedFamilyId }
}

export async function registerUser(input: {
	username: string
	email: string
	password: string
}): Promise<{ user: PublicUser; accessToken: string; refreshToken: string }> {
	const db = getDb()
	const username = input.username.trim()
	const email = input.email.trim().toLowerCase()

	const existing = await db.get(
		"SELECT id, username, email FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)",
		username,
		email,
	)

	if (existing) {
		if (String(existing.email).toLowerCase() === email) {
			throw new AuthError("Email is already registered", 409, "EMAIL_EXISTS")
		}
		throw new AuthError("Username is already taken", 409, "USERNAME_EXISTS")
	}

	const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS)
	const userId = crypto.randomUUID()
	const now = new Date().toISOString()
	const verificationToken = crypto.randomBytes(32).toString("hex")
	const verificationHash = sha256(verificationToken)
	const verificationExpires = new Date(
		Date.now() + 24 * 60 * 60 * 1000,
	).toISOString()

	await withTransaction(async (tx) => {
		await tx.run(
			`INSERT INTO users (
				id, username, email, password_hash, email_verified,
				email_verification_token_hash, email_verification_expires_at,
				failed_login_attempts, created_at, updated_at
			) VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, ?)`,
			userId,
			username,
			email,
			passwordHash,
			verificationHash,
			verificationExpires,
			now,
			now,
		)
	})

	const user: PublicUser = {
		id: userId,
		username,
		email,
		emailVerified: false,
		createdAt: now,
	}

	const { token: accessToken } = issueAccessToken(user)
	const { rawRefreshToken: refreshToken } = await createRefreshTokenRecord(userId)

	await recordAuditLog({
		actorId: userId,
		action: "USER_REGISTERED",
		targetUserId: userId,
		metadata: { username },
	})

	return { user, accessToken, refreshToken }
}

export async function loginUser(input: {
	identifier: string
	password: string
	ip?: string
}): Promise<{ user: PublicUser; accessToken: string; refreshToken: string }> {
	const db = getDb()
	const identifier = input.identifier.trim()
	const row = await db.get(
		`SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)`,
		identifier,
		identifier,
	)

	if (!row) {
		await recordAuditLog({
			action: "LOGIN_FAILED",
			metadata: { reason: "USER_NOT_FOUND", ip: input.ip || "unknown" },
		})
		throw new AuthError("Invalid credentials", 401, "INVALID_CREDENTIALS")
	}

	const userId = String(row.id)
	const lockedUntil = row.locked_until ? new Date(String(row.locked_until)) : null
	if (lockedUntil && lockedUntil.getTime() > Date.now()) {
		await recordAuditLog({
			actorId: userId,
			action: "LOGIN_BLOCKED_LOCKED",
			targetUserId: userId,
			metadata: { ip: input.ip || "unknown" },
		})
		throw new AuthError(
			"Too many failed login attempts. Account temporarily locked. Please try again later.",
			423,
			"ACCOUNT_LOCKED",
		)
	}

	const passwordValid = await bcrypt.compare(
		input.password,
		String(row.password_hash),
	)

	if (!passwordValid) {
		const attempts = Number(row.failed_login_attempts || 0) + 1
		const shouldLock = attempts >= MAX_FAILED_ATTEMPTS
		const nextLockedUntil = shouldLock
			? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString()
			: null

		await db.run(
			`UPDATE users
			 SET failed_login_attempts = ?, locked_until = ?, updated_at = ?
			 WHERE id = ?`,
			attempts,
			nextLockedUntil,
			new Date().toISOString(),
			userId,
		)

		await recordAuditLog({
			actorId: userId,
			action: "LOGIN_FAILED",
			targetUserId: userId,
			metadata: {
				attempts,
				locked: shouldLock,
				ip: input.ip || "unknown",
			},
		})

		if (shouldLock) {
			throw new AuthError(
				"Too many failed login attempts. Account temporarily locked. Please try again later.",
				423,
				"ACCOUNT_LOCKED",
			)
		}
		throw new AuthError("Invalid credentials", 401, "INVALID_CREDENTIALS")
	}

	await db.run(
		`UPDATE users
		 SET failed_login_attempts = 0, locked_until = NULL, updated_at = ?
		 WHERE id = ?`,
		new Date().toISOString(),
		userId,
	)

	const user = mapPublicUser(row)
	const { token: accessToken } = issueAccessToken(user)
	const { rawRefreshToken: refreshToken } = await createRefreshTokenRecord(user.id)

	await recordAuditLog({
		actorId: user.id,
		action: "LOGIN_SUCCESS",
		targetUserId: user.id,
		metadata: { ip: input.ip || "unknown" },
	})

	return { user, accessToken, refreshToken }
}

export async function rotateRefreshToken(rawRefreshToken: string): Promise<{
	user: PublicUser
	accessToken: string
	refreshToken: string
}> {
	const db = getDb()
	const tokenHash = sha256(rawRefreshToken)
	const row = await db.get(
		"SELECT * FROM refresh_tokens WHERE token_hash = ?",
		tokenHash,
	)

	if (!row) {
		throw new AuthError("Invalid refresh token", 401, "INVALID_REFRESH_TOKEN")
	}

	const userId = String(row.user_id)
	const familyId = String(row.family_id)
	const nowIso = new Date().toISOString()

	if (row.revoked_at || row.replaced_by_token_id) {
		await db.run(
			`UPDATE refresh_tokens
			 SET revoked_at = COALESCE(revoked_at, ?)
			 WHERE family_id = ?`,
			nowIso,
			familyId,
		)

		await recordAuditLog({
			actorId: userId,
			action: "REFRESH_TOKEN_REUSE_DETECTED",
			targetUserId: userId,
			metadata: { familyId },
		})

		throw new AuthError(
			"Session invalidated due to token reuse",
			401,
			"SESSION_REVOKED",
		)
	}

	if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
		await db.run(
			"UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?",
			nowIso,
			String(row.id),
		)
		throw new AuthError("Session expired", 401, "SESSION_EXPIRED")
	}

	const userRow = await db.get("SELECT * FROM users WHERE id = ?", userId)
	if (!userRow) {
		throw new AuthError("User not found", 401, "USER_NOT_FOUND")
	}

	const rotated = await withTransaction(async (tx) => {
		const next = await createRefreshTokenRecord(userId, familyId, tx)
		await tx.run(
			`UPDATE refresh_tokens
			 SET revoked_at = ?, replaced_by_token_id = ?
			 WHERE id = ?`,
			nowIso,
			next.tokenId,
			String(row.id),
		)
		return next
	})

	const user = mapPublicUser(userRow)
	const { token: accessToken } = issueAccessToken(user)
	return { user, accessToken, refreshToken: rotated.rawRefreshToken }
}

export async function verifyAccessToken(
	token: string,
): Promise<PublicUser & { jti: string; expIso: string }> {
	let decoded: AccessTokenClaims
	try {
		decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
			algorithms: ["HS256"],
		}) as AccessTokenClaims
	} catch (error) {
		if (error instanceof jwt.TokenExpiredError) {
			throw new AuthError("Session expired", 401, "SESSION_EXPIRED")
		}
		throw new AuthError("Unauthorized", 401, "UNAUTHORIZED")
	}

	if (!decoded || decoded.type !== "access" || !decoded.sub || !decoded.jti) {
		throw new AuthError("Invalid access token", 401, "UNAUTHORIZED")
	}

	const db = getDb()
	const revoked = await db.get(
		"SELECT jti FROM revoked_access_tokens WHERE jti = ?",
		decoded.jti,
	)
	if (revoked) {
		throw new AuthError("Token has been revoked", 401, "TOKEN_REVOKED")
	}

	const userRow = await db.get("SELECT * FROM users WHERE id = ?", decoded.sub)
	if (!userRow) {
		throw new AuthError("User account not found", 401, "UNAUTHORIZED")
	}

	const expIso =
		typeof decoded.exp === "number"
			? new Date(decoded.exp * 1000).toISOString()
			: new Date(Date.now() + 15 * 60 * 1000).toISOString()

	return {
		...mapPublicUser(userRow),
		jti: decoded.jti,
		expIso,
	}
}

export async function logoutUser(input: {
	userId?: string
	accessJti?: string
	accessExpIso?: string
	refreshToken?: string
}): Promise<void> {
	const db = getDb()
	const nowIso = new Date().toISOString()

	if (input.accessJti) {
		await db.run(
			`INSERT INTO revoked_access_tokens (jti, expires_at)
			 VALUES (?, ?)
			 ON CONFLICT(jti) DO NOTHING`,
			input.accessJti,
			input.accessExpIso || new Date(Date.now() + 60 * 60 * 1000).toISOString(),
		)
	}

	if (input.refreshToken) {
		await db.run(
			`UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ?`,
			nowIso,
			sha256(input.refreshToken),
		)
	}

	await db.run("DELETE FROM revoked_access_tokens WHERE expires_at < ?", nowIso)

	if (input.userId) {
		await recordAuditLog({
			actorId: input.userId,
			action: "USER_LOGOUT",
			targetUserId: input.userId,
		})
	}
}

export async function getUserById(userId: string): Promise<PublicUser | null> {
	const db = getDb()
	const row = await db.get("SELECT * FROM users WHERE id = ?", userId)
	return row ? mapPublicUser(row) : null
}

export async function verifyEmailByToken(token: string): Promise<PublicUser> {
	const db = getDb()
	const tokenHash = sha256(token)
	const row = await db.get(
		"SELECT * FROM users WHERE email_verification_token_hash = ?",
		tokenHash,
	)

	if (!row) {
		throw new AuthError("Invalid verification token", 400, "INVALID_TOKEN")
	}

	const expiresAt = row.email_verification_expires_at
		? new Date(String(row.email_verification_expires_at)).getTime()
		: 0
	if (expiresAt <= Date.now()) {
		throw new AuthError("Verification token expired", 400, "TOKEN_EXPIRED")
	}

	const nowIso = new Date().toISOString()
	await db.run(
		`UPDATE users
		 SET email_verified = 1, email_verification_token_hash = NULL, email_verification_expires_at = NULL, updated_at = ?
		 WHERE id = ?`,
		nowIso,
		String(row.id),
	)

	await recordAuditLog({
		actorId: String(row.id),
		action: "EMAIL_VERIFIED",
		targetUserId: String(row.id),
	})

	const updated = await db.get("SELECT * FROM users WHERE id = ?", String(row.id))
	return mapPublicUser(updated!)
}

export async function createPasswordResetRequest(
	email: string,
): Promise<{ accepted: true }> {
	const db = getDb()
	const normalized = email.trim().toLowerCase()
	const row = await db.get(
		"SELECT id FROM users WHERE LOWER(email) = LOWER(?)",
		normalized,
	)

	if (row) {
		const rawToken = crypto.randomBytes(32).toString("hex")
		const tokenHash = sha256(rawToken)
		const now = new Date()
		const expiresAt = new Date(now.getTime() + 30 * 60 * 1000).toISOString()

		await db.run(
			`INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at)
			 VALUES (?, ?, ?, ?, ?)`,
			crypto.randomUUID(),
			String(row.id),
			tokenHash,
			expiresAt,
			now.toISOString(),
		)

		await recordAuditLog({
			actorId: String(row.id),
			action: "PASSWORD_RESET_REQUESTED",
			targetUserId: String(row.id),
		})
	}

	return { accepted: true }
}

export async function resetPasswordWithToken(input: {
	token: string
	newPassword: string
}): Promise<void> {
	const db = getDb()
	const tokenHash = sha256(input.token)
	const row = await db.get(
		"SELECT * FROM password_reset_tokens WHERE token_hash = ?",
		tokenHash,
	)

	if (!row || row.used_at) {
		throw new AuthError("Invalid or already used reset token", 400, "INVALID_TOKEN")
	}

	if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
		throw new AuthError("Reset token expired", 400, "TOKEN_EXPIRED")
	}

	const passwordHash = await bcrypt.hash(input.newPassword, BCRYPT_ROUNDS)
	const nowIso = new Date().toISOString()
	const userId = String(row.user_id)

	await withTransaction(async (tx) => {
		await tx.run(
			`UPDATE users
			 SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = ?
			 WHERE id = ?`,
			passwordHash,
			nowIso,
			userId,
		)

		await tx.run(
			`UPDATE password_reset_tokens SET used_at = ? WHERE id = ?`,
			nowIso,
			String(row.id),
		)

		await tx.run(
			`UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?`,
			nowIso,
			userId,
		)
	})

	await recordAuditLog({
		actorId: userId,
		action: "PASSWORD_RESET_COMPLETED",
		targetUserId: userId,
	})
}
