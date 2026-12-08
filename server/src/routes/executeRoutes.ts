import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"
import { env } from "../config/env"
import {
	AuthenticatedRequest,
	requireAuth,
} from "../middleware/authMiddleware"
import {
	executeCodeLocally,
	getAvailableRuntimes,
} from "../services/codeRunnerService"
import { requireActiveRoomAccess } from "../services/rbacService"

const router = Router()

const executeLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: env.NODE_ENV === "test" ? 200 : 30,
	standardHeaders: true,
	legacyHeaders: false,
	message: {
		error: "Too many code execution requests. Please wait a moment.",
		code: "RATE_LIMITED",
	},
})

const executeSchema = z.object({
	roomCode: z.string().trim().min(3).max(128).optional(),
	language: z.string().trim().min(1).max(64),
	version: z.string().trim().max(64).optional(),
	files: z
		.array(
			z.object({
				name: z.string().max(255).optional(),
				content: z.string().max(512 * 1024),
			}),
		)
		.min(1)
		.max(5),
	stdin: z.string().max(64 * 1024).optional().default(""),
})

router.get("/runtimes", requireAuth, async (_req, res, next) => {
	try {
		const runtimes = await getAvailableRuntimes()
		res.status(200).json(runtimes)
	} catch (error) {
		next(error)
	}
})

router.post(
	"/execute",
	requireAuth,
	executeLimiter,
	async (req: AuthenticatedRequest, res, next) => {
		try {
			const parsed = executeSchema.safeParse(req.body)
			if (!parsed.success) {
				res.status(400).json({
					error: parsed.error.issues[0]?.message || "Invalid execution payload",
					code: "VALIDATION_ERROR",
				})
				return
			}

			if (parsed.data.roomCode) {
				await requireActiveRoomAccess(
					parsed.data.roomCode,
					req.authUser!.id,
					"execute_code",
				)
			}

			const result = await executeCodeLocally({
				language: parsed.data.language,
				version: parsed.data.version,
				files: parsed.data.files,
				stdin: parsed.data.stdin,
			})

			res.status(200).json(result)
		} catch (error) {
			if (error instanceof Error && error.message.startsWith("Unsupported")) {
				res.status(400).json({
					error: error.message,
					code: "UNSUPPORTED_LANGUAGE",
				})
				return
			}
			next(error)
		}
	},
)

export default router
