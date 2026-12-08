import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"
import { env } from "../config/env"
import { requireAuth } from "../middleware/authMiddleware"

const router = Router()

const copilotLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: env.NODE_ENV === "test" ? 200 : 20,
	standardHeaders: true,
	legacyHeaders: false,
	message: {
		error: "Too many Copilot requests. Please wait a moment.",
		code: "RATE_LIMITED",
	},
})

const generateSchema = z.object({
	prompt: z.string().trim().min(1, "Please write a prompt").max(4000),
})

const SYSTEM_INSTRUCTION =
	"You are a code generator copilot for project named Orbit X. Generate code based on the given prompt without any explanation. Return only the code, formatted in Markdown using the appropriate language syntax (e.g., js for JavaScript, py for Python). Do not include any additional text or explanations. If you don't know the answer, respond with 'I don't know'."

router.post("/copilot/generate", requireAuth, copilotLimiter, async (req, res, next) => {
	try {
		if (!env.GEMINI_API_KEY) {
			res.status(503).json({
				error: "Copilot API key is not configured on the server",
				code: "COPILOT_NOT_CONFIGURED",
			})
			return
		}

		const parsed = generateSchema.safeParse(req.body)
		if (!parsed.success) {
			res.status(400).json({
				error: parsed.error.issues[0]?.message || "Invalid prompt",
				code: "VALIDATION_ERROR",
			})
			return
		}

		const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`
		const response = await fetch(endpoint, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				systemInstruction: {
					parts: [{ text: SYSTEM_INSTRUCTION }],
				},
				contents: [
					{
						role: "user",
						parts: [{ text: parsed.data.prompt }],
					},
				],
			}),
			signal: AbortSignal.timeout(30_000),
		})

		const payload = (await response.json().catch(() => null)) as {
			candidates?: Array<{
				content?: { parts?: Array<{ text?: string }> }
			}>
			error?: { message?: string }
		} | null

		if (!response.ok) {
			res.status(response.status >= 400 && response.status < 500 ? 502 : 502).json({
				error: payload?.error?.message || "Failed to generate code from AI provider",
				code: "COPILOT_UPSTREAM_ERROR",
			})
			return
		}

		const code =
			payload?.candidates?.[0]?.content?.parts
				?.map((part) => part.text || "")
				.join("")
				.trim() || ""

		if (!code) {
			res.status(502).json({
				error: "AI provider returned an empty response",
				code: "COPILOT_EMPTY_RESPONSE",
			})
			return
		}

		res.status(200).json({ code })
	} catch (error) {
		next(error)
	}
})

export default router
