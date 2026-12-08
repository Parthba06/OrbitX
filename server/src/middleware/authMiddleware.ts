import { NextFunction, Request, Response } from "express"
import { PublicUser, verifyAccessToken } from "../services/authService"
import { ACCESS_COOKIE_NAME } from "./security"

export interface AuthenticatedRequest extends Request {
	authUser?: PublicUser & { jti: string; expIso: string }
}

export function extractAccessTokenFromRequest(req: Request): string | null {
	const authHeader = req.headers.authorization
	if (authHeader && authHeader.startsWith("Bearer ")) {
		return authHeader.slice(7).trim()
	}
	const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME]
	if (typeof cookieToken === "string" && cookieToken.length > 0) {
		return cookieToken
	}
	return null
}

export async function requireAuth(
	req: AuthenticatedRequest,
	res: Response,
	next: NextFunction,
): Promise<void> {
	const token = extractAccessTokenFromRequest(req)
	if (!token) {
		res.status(401).json({
			error: "Authentication required",
			code: "UNAUTHORIZED",
		})
		return
	}

	try {
		req.authUser = await verifyAccessToken(token)
		next()
	} catch (error) {
		next(error)
	}
}
