import { createOrbitXServer } from "./app"
import { env } from "./config/env"
import { closeDatabase, getDbDialect } from "./db/database"

async function start() {
	const { httpServer, hub } = await createOrbitXServer()

	console.log(`Socket.IO initialized on path ${env.SOCKET_PATH}`)
	console.log(`Database dialect: ${getDbDialect()}`)

	httpServer.listen(env.PORT, env.HOST, () => {
		console.log(`Server started on ${env.HOST}`)
		console.log(`API listening on port ${env.PORT}`)
	})

	let shuttingDown = false
	const shutdown = async (signal: string) => {
		if (shuttingDown) return
		shuttingDown = true
		console.log(`Received ${signal}. Starting graceful shutdown...`)

		const forceTimer = setTimeout(() => {
			console.error("Graceful shutdown timed out; forcing exit.")
			process.exit(1)
		}, 10_000)

		try {
			await new Promise<void>((resolve) => {
				hub.io.close(() => resolve())
			})
			await new Promise<void>((resolve) => {
				httpServer.close(() => resolve())
			})
			await closeDatabase()
			clearTimeout(forceTimer)
			console.log("Graceful shutdown complete.")
			process.exit(0)
		} catch (error) {
			console.error("Error during shutdown:", error)
			clearTimeout(forceTimer)
			process.exit(1)
		}
	}

	process.on("SIGTERM", () => void shutdown("SIGTERM"))
	process.on("SIGINT", () => void shutdown("SIGINT"))
}

start().catch((error) => {
	console.error("Failed to start OrbitX server:", error)
	process.exit(1)
})
