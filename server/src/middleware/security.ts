import crypto from "crypto"
import { NextFunction, Request, Response } from "express"
import rateLimit from "express-rate-limit"
import helmet from "helmet"
import { env } from "../config/env"
import { AuthError } from "../services/authService"
import { AuthorizationError } from "../services/rbacService"
import { RoomServiceError } from "../services/roomService"

export const ACCESS_COOKIE_NAME = "ox_access_token"
export const REFRESH_COOKIE_NAME = "ox_refresh_token"
export const CSRF_COOKIE_NAME = "ox_csrf_token"

export function getAllowedOrigins(): string[] {
	return env.CORS_ORIGIN.split(",")
		.map((origin) => origin.trim())
		.filter(Boolean)
}

export const securityHeadersMiddleware = helmet({
	contentSecurityPolicy: false,
	crossOriginEmbedderPolicy: false,
	frameguard: { action: "deny" },
	referrerPolicy: { policy: "strict-origin-when-cross-origin" },
})

export const authRateLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: env.NODE_ENV === "test" ? 200 : 20,
	standardHeaders: true,
	legacyHeaders: false,
	message: {
		error: "Too many authentication attempts. Please try again shortly.",
		code: "RATE_LIMITED",
	},
})

export const apiRateLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: env.NODE_ENV === "test" ? 1000 : 120,
	standardHeaders: true,
	legacyHeaders: false,
	message: {
		error: "Too many requests. Please slow down.",
		code: "RATE_LIMITED",
	},
})

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

export function csrfProtectionMiddleware(
	req: Request,
	res: Response,
	next: NextFunction,
): void {
	if (SAFE_METHODS.has(req.method)) {
		next()
		return
	}

	// Only enforce double-submit CSRF check when browser cookies are used without explicit Bearer auth
	const hasAuthCookie = Boolean(
		req.cookies?.[ACCESS_COOKIE_NAME] || req.cookies?.[REFRESH_COOKIE_NAME],
	)
	const hasBearerHeader = Boolean(
		req.headers.authorization?.startsWith("Bearer "),
	)

	if (!hasAuthCookie || hasBearerHeader) {
		next()
		return
	}

	const cookieToken = req.cookies?.[CSRF_COOKIE_NAME]
	const headerToken = req.headers["x-csrf-token"]

	if (
		typeof cookieToken !== "string" ||
		typeof headerToken !== "string" ||
		cookieToken.length < 16 ||
		cookieToken.length !== headerToken.length ||
		!crypto.timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken))
	) {
		res.status(403).json({
			error: "Invalid or missing CSRF token",
			code: "CSRF_INVALID",
		})
		return
	}

	next()
}

export function issueCsrfCookie(res: Response): string {
	const token = crypto.randomBytes(24).toString("hex")
	res.cookie(CSRF_COOKIE_NAME, token, {
		httpOnly: false,
		sameSite: env.COOKIE_SAME_SITE,
		secure: env.COOKIE_SECURE,
		path: "/",
	})
	return token
}

export function setAuthCookies(
	res: Response,
	accessToken: string,
	refreshToken: string,
): string {
	res.cookie(ACCESS_COOKIE_NAME, accessToken, {
		httpOnly: true,
		sameSite: env.COOKIE_SAME_SITE,
		secure: env.COOKIE_SECURE,
		maxAge: 15 * 60 * 1000,
		path: "/",
	})

	res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
		httpOnly: true,
		sameSite: env.COOKIE_SAME_SITE,
		secure: env.COOKIE_SECURE,
		maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
		path: "/api/auth",
	})

	return issueCsrfCookie(res)
}

export function clearAuthCookies(res: Response): void {
	const opts = {
		sameSite: env.COOKIE_SAME_SITE,
		secure: env.COOKIE_SECURE,
	}
	res.clearCookie(ACCESS_COOKIE_NAME, { ...opts, path: "/" })
	res.clearCookie(REFRESH_COOKIE_NAME, { ...opts, path: "/api/auth" })
	res.clearCookie(CSRF_COOKIE_NAME, { ...opts, path: "/" })
}

export function errorHandlerMiddleware(
	err: unknown,
	_req: Request,
	res: Response,
	_next: NextFunction,
): void {
	if (
		err instanceof AuthError ||
		err instanceof AuthorizationError ||
		err instanceof RoomServiceError
	) {
		res.status(err.statusCode).json({
			error: err.message,
			code: err.code,
		})
		return
	}

	console.error("Unhandled API error:", err)
	res.status(500).json({
		error: "Internal server error",
		code: "INTERNAL_ERROR",
	})
}
