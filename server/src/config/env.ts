import dotenv from "dotenv"
import path from "path"
import { z } from "zod"

dotenv.config()

const envSchema = z.object({
	NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
	PORT: z.coerce.number().int().min(1).max(65535).default(3000),
	HOST: z.string().min(1).default("0.0.0.0"),
	CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
	SOCKET_PATH: z.string().min(1).default("/socket.io"),
	JWT_ACCESS_SECRET: z
		.string()
		.min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
	JWT_REFRESH_SECRET: z
		.string()
		.min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
	DATABASE_URL: z.string().optional().default(""),
	PG_SSL: z
		.enum(["true", "false"])
		.optional()
		.transform((val) =>
			val === undefined
				? process.env.NODE_ENV === "production"
				: val === "true",
		),
	DB_PATH: z.string().min(1).default(path.join(".", "data", "orbitx.db")),
	ACCESS_TOKEN_TTL: z.string().min(2).default("15m"),
	REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
	COOKIE_SECURE: z
		.enum(["true", "false"])
		.optional()
		.transform((val) =>
			val === undefined
				? process.env.NODE_ENV === "production"
				: val === "true",
		),
	COOKIE_SAME_SITE: z
		.enum(["lax", "strict", "none"])
		.optional()
		.transform((val) =>
			val || (process.env.NODE_ENV === "production" ? "none" : "lax"),
		),
	PISTON_API_URL: z.string().optional().default(""),
	PISTON_API_KEY: z.string().optional().default(""),
	GEMINI_API_KEY: z.string().optional().default(""),
	GEMINI_MODEL: z.string().min(1).default("gemini-3.5-flash-lite"),
})

export type AppEnv = z.infer<typeof envSchema>

export function loadEnv(): AppEnv {
	const raw = {
		...process.env,
		JWT_ACCESS_SECRET:
			process.env.JWT_ACCESS_SECRET ||
			(process.env.NODE_ENV === "production"
				? undefined
				: "dev-only-access-secret-replace-in-prod-000000000001"),
		JWT_REFRESH_SECRET:
			process.env.JWT_REFRESH_SECRET ||
			(process.env.NODE_ENV === "production"
				? undefined
				: "dev-only-refresh-secret-replace-in-prod-000000000002"),
	}

	const parsed = envSchema.safeParse(raw)
	if (!parsed.success) {
		const issues = parsed.error.issues
			.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
			.join("; ")
		throw new Error(`Invalid environment configuration: ${issues}`)
	}
	return parsed.data
}

export const env = loadEnv()
