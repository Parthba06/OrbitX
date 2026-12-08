import cookieParser from "cookie-parser"
import cors from "cors"
import express, { Express, Request, Response } from "express"
import http from "http"
import path from "path"
import { env } from "./config/env"
import { checkDatabaseHealth, getDbDialect, initDatabase } from "./db/database"
import {
	apiRateLimiter,
	csrfProtectionMiddleware,
	errorHandlerMiddleware,
	getAllowedOrigins,
	securityHeadersMiddleware,
} from "./middleware/security"
import { createSocketServer, RoomRealtimeHub } from "./realtime/socketServer"
import authRoutes from "./routes/authRoutes"
import copilotRoutes from "./routes/copilotRoutes"
import executeRoutes from "./routes/executeRoutes"
import { createRoomRouter } from "./routes/roomRoutes"
import terminalRoutes from "./routes/terminalRoutes"

export interface OrbitXServerBundle {
	app: Express
	httpServer: http.Server
	hub: RoomRealtimeHub
}

export async function createOrbitXServer(
	dbPath?: string,
): Promise<OrbitXServerBundle> {
	await initDatabase(dbPath)

	const app = express()
	app.disable("x-powered-by")
	app.set("trust proxy", 1)

	app.use(securityHeadersMiddleware)
	app.use(
		cors({
			origin: getAllowedOrigins(),
			credentials: true,
		}),
	)
	app.use(cookieParser())
	app.use(express.json({ limit: "1mb" }))
	app.use(csrfProtectionMiddleware)
	app.use("/api", apiRateLimiter)

	if (env.NODE_ENV === "production") {
		app.use((req, res, next) => {
			const start = Date.now()
			res.on("finish", () => {
				if (req.originalUrl !== "/health" || res.statusCode >= 400) {
					console.log(
						JSON.stringify({
							level: res.statusCode >= 500 ? "error" : "info",
							method: req.method,
							path: req.originalUrl,
							status: res.statusCode,
							durationMs: Date.now() - start,
						}),
					)
				}
			})
			next()
		})
	}

	app.use(express.static(path.join(__dirname, "..", "public")))

	const httpServer = http.createServer(app)
	let hubRef: RoomRealtimeHub | null = null

	app.use("/api/auth", authRoutes)
	app.use("/api", copilotRoutes)
	app.use("/api", executeRoutes)
	app.use("/api", terminalRoutes)
	app.use("/api", createRoomRouter(() => hubRef))

	app.get("/health", async (_req: Request, res: Response) => {
		const dbHealthy = await checkDatabaseHealth()
		if (!dbHealthy) {
			res.status(503).json({
				status: "degraded",
				db: getDbDialect(),
			})
			return
		}
		res.status(200).json({
			status: "ok",
			db: getDbDialect(),
			uptimeSeconds: Math.round(process.uptime()),
		})
	})

	app.get("/", (_req: Request, res: Response) => {
		res.sendFile(path.join(__dirname, "..", "public", "index.html"))
	})

	app.use(errorHandlerMiddleware)

	const hub = createSocketServer(httpServer)
	hubRef = hub

	return { app, httpServer, hub }
}
