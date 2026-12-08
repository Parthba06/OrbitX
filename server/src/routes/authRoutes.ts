import { Router } from "express"
import { z } from "zod"
import {
	AuthenticatedRequest,
	extractAccessTokenFromRequest,
	requireAuth,
} from "../middleware/authMiddleware"
import {
	authRateLimiter,
	clearAuthCookies,
	issueCsrfCookie,
	REFRESH_COOKIE_NAME,
	setAuthCookies,
} from "../middleware/security"
import {
	createPasswordResetRequest,
	loginUser,
	logoutUser,
	registerUser,
	resetPasswordWithToken,
	rotateRefreshToken,
	verifyAccessToken,
	verifyEmailByToken,
} from "../services/authService"

const router = Router()

const registerSchema = z.object({
	username: z
		.string()
		.trim()
		.min(3, "Username must be at least 3 characters")
		.max(32, "Username must be at most 32 characters")
		.regex(
			/^[a-zA-Z0-9_-]+$/,
			"Username can only contain letters, numbers, underscores, and hyphens",
		),
	email: z.string().trim().email("Valid email address is required").max(255),
	password: z
		.string()
		.min(8, "Password must be at least 8 characters")
		.max(128, "Password is too long")
		.regex(/[A-Za-z]/, "Password must contain at least one letter")
		.regex(/[0-9]/, "Password must contain at least one number"),
})

const loginSchema = z.object({
	identifier: z.string().trim().min(1, "Username or email is required").max(255),
	password: z.string().min(1, "Password is required").max(128),
})

const resetPasswordSchema = z.object({
	token: z.string().trim().min(10).max(256),
	newPassword: z
		.string()
		.min(8, "Password must be at least 8 characters")
		.max(128)
		.regex(/[A-Za-z]/, "Password must contain at least one letter")
		.regex(/[0-9]/, "Password must contain at least one number"),
})

router.get("/csrf", (_req, res) => {
	const csrfToken = issueCsrfCookie(res)
	res.status(200).json({ csrfToken })
})

router.post("/register", authRateLimiter, async (req, res, next) => {
	try {
		const parsed = registerSchema.safeParse(req.body)
		if (!parsed.success) {
			res.status(400).json({
				error: parsed.error.issues[0]?.message || "Invalid registration input",
				code: "VALIDATION_ERROR",
			})
			return
		}

		const result = await registerUser(parsed.data)
		const csrfToken = setAuthCookies(
			res,
			result.accessToken,
			result.refreshToken,
		)
		res.status(201).json({
			user: result.user,
			accessToken: result.accessToken,
			refreshToken: result.refreshToken,
			csrfToken,
		})
	} catch (error) {
		next(error)
	}
})

router.post("/login", authRateLimiter, async (req, res, next) => {
	try {
		const parsed = loginSchema.safeParse(req.body)
		if (!parsed.success) {
			res.status(400).json({
				error: parsed.error.issues[0]?.message || "Invalid login input",
				code: "VALIDATION_ERROR",
			})
			return
		}

		const result = await loginUser({
			identifier: parsed.data.identifier,
			password: parsed.data.password,
			ip: req.ip,
		})
		const csrfToken = setAuthCookies(
			res,
			result.accessToken,
			result.refreshToken,
		)
		res.status(200).json({
			user: result.user,
			accessToken: result.accessToken,
			refreshToken: result.refreshToken,
			csrfToken,
		})
	} catch (error) {
		next(error)
	}
})

router.post("/refresh", authRateLimiter, async (req, res, next) => {
	try {
		const cookieRefresh = req.cookies?.[REFRESH_COOKIE_NAME]
		const bodyRefresh =
			typeof req.body?.refreshToken === "string"
				? req.body.refreshToken
				: undefined
		const refreshToken =
			typeof cookieRefresh === "string" && cookieRefresh.length > 0
				? cookieRefresh
				: bodyRefresh

		if (!refreshToken) {
			res.status(401).json({
				error: "Refresh token missing",
				code: "NO_REFRESH_TOKEN",
			})
			return
		}

		const rotated = await rotateRefreshToken(refreshToken)
		const csrfToken = setAuthCookies(
			res,
			rotated.accessToken,
			rotated.refreshToken,
		)
		res.status(200).json({
			user: rotated.user,
			accessToken: rotated.accessToken,
			refreshToken: rotated.refreshToken,
			csrfToken,
		})
	} catch (error) {
		clearAuthCookies(res)
		next(error)
	}
})

router.post("/logout", async (req: AuthenticatedRequest, res) => {
	const accessToken = extractAccessTokenFromRequest(req)
	let userId: string | undefined
	let accessJti: string | undefined
	let accessExpIso: string | undefined

	if (accessToken) {
		try {
			const verified = await verifyAccessToken(accessToken)
			userId = verified.id
			accessJti = verified.jti
			accessExpIso = verified.expIso
		} catch {
			// Still proceed with refresh token revocation & cookie clearing
		}
	}

	const cookieRefresh = req.cookies?.[REFRESH_COOKIE_NAME]
	const bodyRefresh =
		typeof req.body?.refreshToken === "string"
			? req.body.refreshToken
			: undefined

	await logoutUser({
		userId,
		accessJti,
		accessExpIso,
		refreshToken:
			typeof cookieRefresh === "string" && cookieRefresh.length > 0
				? cookieRefresh
				: bodyRefresh,
	})

	clearAuthCookies(res)
	res.status(200).json({ ok: true })
})

router.get("/me", requireAuth, (req: AuthenticatedRequest, res) => {
	res.status(200).json({ user: req.authUser })
})

router.post("/verify-email", authRateLimiter, async (req, res, next) => {
	try {
		const token =
			typeof req.body?.token === "string" ? req.body.token.trim() : ""
		if (!token) {
			res.status(400).json({
				error: "Verification token is required",
				code: "VALIDATION_ERROR",
			})
			return
		}
		const user = await verifyEmailByToken(token)
		res.status(200).json({ user })
	} catch (error) {
		next(error)
	}
})

router.post("/forgot-password", authRateLimiter, async (req, res, next) => {
	try {
		const emailSchema = z.object({ email: z.string().trim().email().max(255) })
		const parsed = emailSchema.safeParse(req.body)
		if (!parsed.success) {
			res.status(400).json({
				error: "Valid email address is required",
				code: "VALIDATION_ERROR",
			})
			return
		}
		await createPasswordResetRequest(parsed.data.email)
		res.status(200).json({
			message: "If an account with that email exists, password reset instructions have been issued.",
		})
	} catch (error) {
		next(error)
	}
})

router.post("/reset-password", authRateLimiter, async (req, res, next) => {
	try {
		const parsed = resetPasswordSchema.safeParse(req.body)
		if (!parsed.success) {
			res.status(400).json({
				error: parsed.error.issues[0]?.message || "Invalid reset payload",
				code: "VALIDATION_ERROR",
			})
			return
		}
		await resetPasswordWithToken(parsed.data)
		res.status(200).json({ message: "Password has been reset successfully" })
	} catch (error) {
		next(error)
	}
})

export default router
