import { spawn } from "child_process"
import { Router } from "express"
import rateLimit from "express-rate-limit"
import fs from "fs"
import os from "os"
import path from "path"
import { z } from "zod"
import { env } from "../config/env"
import { AuthenticatedRequest, requireAuth } from "../middleware/authMiddleware"
import { requireActiveRoomAccess } from "../services/rbacService"
import { getRoomFileStructure } from "../services/roomService"

interface TreeNode {
	id?: string
	name: string
	type: "file" | "directory"
	content?: string
	children?: TreeNode[]
}

function flattenTree(node: TreeNode, prefix = ""): Array<{ name: string; content: string }> {
	if (node.type === "file") {
		return [{ name: prefix ? `${prefix}/${node.name}` : node.name, content: node.content || "" }]
	}
	const items: Array<{ name: string; content: string }> = []
	for (const child of node.children || []) {
		const nextPrefix =
			node.id === "root" || !prefix ? (node.id === "root" ? "" : node.name) : `${prefix}/${node.name}`
		if (child.type === "file") {
			items.push({
				name: nextPrefix ? `${nextPrefix}/${child.name}` : child.name,
				content: child.content || "",
			})
		} else {
			items.push(...flattenTree(child, nextPrefix))
		}
	}
	return items
}

const router = Router()

const terminalLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: env.NODE_ENV === "test" ? 200 : 60,
	standardHeaders: true,
	legacyHeaders: false,
	message: {
		error: "Too many terminal commands. Please wait a moment.",
		code: "RATE_LIMITED",
	},
})

const terminalExecSchema = z.object({
	roomCode: z.string().trim().min(3).max(128).optional(),
	command: z.string().trim().min(1).max(1000),
	files: z
		.array(
			z.object({
				name: z.string().min(1).max(255),
				content: z.string().max(512 * 1024),
			}),
		)
		.max(50)
		.optional()
		.default([]),
})

const ALLOWED_COMMANDS = new Set([
	"node",
	"python",
	"python3",
	"py",
	"javac",
	"java",
	"gcc",
	"g++",
	"tsc",
	"go",
	"rustc",
	"php",
	"ruby",
])

function tokenizeCommand(input: string): string[] {
	const tokens: string[] = []
	let current = ""
	let quote: "'" | '"' | null = null

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]
		if (quote) {
			if (ch === quote) {
				quote = null
			} else {
				current += ch
			}
			continue
		}
		if (ch === "'" || ch === '"') {
			quote = ch
			continue
		}
		if (/\s/.test(ch)) {
			if (current.length > 0) {
				tokens.push(current)
				current = ""
			}
			continue
		}
		current += ch
	}
	if (current.length > 0) tokens.push(current)
	return tokens
}

function sanitizeRelativeName(name: string): string | null {
	const normalized = name.replace(/\\/g, "/").replace(/^\/+/, "")
	if (!normalized || normalized.includes("..") || path.isAbsolute(normalized)) {
		return null
	}
	return normalized
}

function runProcessInWorkspace(
	cmd: string,
	args: string[],
	cwd: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
	return new Promise((resolve) => {
		let stdout = ""
		let stderr = ""
		const MAX_BYTES = 64 * 1024
		let timedOut = false

		const child = spawn(cmd, args, {
			cwd,
			shell: false,
			windowsHide: true,
			env: {
				PATH: process.env.PATH || "",
				SystemRoot: process.env.SystemRoot || "",
				TEMP: cwd,
				TMP: cwd,
			},
		})

		const timer = setTimeout(() => {
			timedOut = true
			child.kill("SIGKILL")
		}, 15_000)

		child.stdout.on("data", (chunk: Buffer) => {
			if (stdout.length < MAX_BYTES) {
				stdout += chunk.toString("utf8").slice(0, MAX_BYTES - stdout.length)
			}
		})

		child.stderr.on("data", (chunk: Buffer) => {
			if (stderr.length < MAX_BYTES) {
				stderr += chunk.toString("utf8").slice(0, MAX_BYTES - stderr.length)
			}
		})

		child.on("error", (err) => {
			clearTimeout(timer)
			resolve({
				stdout,
				stderr: err.message,
				exitCode: 127,
			})
		})

		child.on("close", (code) => {
			clearTimeout(timer)
			if (timedOut) {
				stderr += (stderr ? "\n" : "") + "Command timed out after 15s."
			}
			resolve({
				stdout,
				stderr,
				exitCode: typeof code === "number" ? code : 1,
			})
		})
	})
}

router.post("/terminal/exec", requireAuth, terminalLimiter, async (req, res, next) => {
	let tempDir: string | null = null
	try {
		const authReq = req as AuthenticatedRequest
		const parsed = terminalExecSchema.safeParse(req.body)
		if (!parsed.success) {
			res.status(400).json({
				error: parsed.error.issues[0]?.message || "Invalid terminal command",
				code: "VALIDATION_ERROR",
			})
			return
		}

		const { roomCode, command, files } = parsed.data
		let roomId: string | null = null
		if (roomCode) {
			const membership = await requireActiveRoomAccess(
				roomCode,
				authReq.authUser!.id,
				"view_room",
			)
			roomId = membership.roomId
		}

		if (/[;&|`$><]/.test(command)) {
			res.status(400).json({
				error: "Shell chaining/redirection operators are disabled in workspace terminal.",
				code: "UNSAFE_COMMAND",
			})
			return
		}

		const tokens = tokenizeCommand(command)
		if (tokens.length === 0) {
			res.status(200).json({ stdout: "", stderr: "", exitCode: 0 })
			return
		}

		const bin = tokens[0].toLowerCase()
		const args = tokens.slice(1)

		for (const arg of args) {
			if (arg.includes("..") || path.isAbsolute(arg)) {
				res.status(400).json({
					error: "Paths outside the room workspace are not permitted.",
					code: "PATH_NOT_ALLOWED",
				})
				return
			}
		}

		if (bin === "help") {
			res.status(200).json({
				stdout: [
					"OrbitX Workspace Terminal (sandboxed to current room files)",
					"Built-ins: help, ls, dir, pwd, cat <file>, echo <text>, clear",
					"Runtimes : node, python, py, javac, java, gcc, g++, tsc, go, rustc, php, ruby",
				].join("\n"),
				stderr: "",
				exitCode: 0,
			})
			return
		}

		if (bin === "pwd") {
			res.status(200).json({
				stdout: `/workspace/${roomCode || "local"}`,
				stderr: "",
				exitCode: 0,
			})
			return
		}

		if (bin === "echo") {
			res.status(200).json({
				stdout: args.join(" "),
				stderr: "",
				exitCode: 0,
			})
			return
		}

		let workspaceFiles = files
		if (workspaceFiles.length === 0 && roomId) {
			const tree = (await getRoomFileStructure(roomId)) as unknown as TreeNode
			workspaceFiles = flattenTree(tree)
		}

		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbitx-term-"))
		const fileNames: string[] = []
		for (const file of workspaceFiles) {
			const safe = sanitizeRelativeName(file.name)
			if (!safe) continue
			const target = path.join(tempDir, safe)
			fs.mkdirSync(path.dirname(target), { recursive: true })
			fs.writeFileSync(target, file.content, "utf8")
			fileNames.push(safe)
		}

		if (bin === "ls" || bin === "dir") {
			res.status(200).json({
				stdout: fileNames.length > 0 ? fileNames.join("\n") : "(empty workspace)",
				stderr: "",
				exitCode: 0,
			})
			return
		}

		if (bin === "cat") {
			const targetRel = args[0] ? sanitizeRelativeName(args[0]) : null
			if (!targetRel) {
				res.status(200).json({ stdout: "", stderr: "Usage: cat <filename>", exitCode: 1 })
				return
			}
			const targetPath = path.join(tempDir, targetRel)
			if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
				res.status(200).json({
					stdout: "",
					stderr: `cat: ${targetRel}: No such file in workspace`,
					exitCode: 1,
				})
				return
			}
			res.status(200).json({
				stdout: fs.readFileSync(targetPath, "utf8"),
				stderr: "",
				exitCode: 0,
			})
			return
		}

		if (!ALLOWED_COMMANDS.has(bin)) {
			res.status(200).json({
				stdout: "",
				stderr: `Command '${tokens[0]}' is not allowed. Type 'help' to see supported commands.`,
				exitCode: 126,
			})
			return
		}

		const result = await runProcessInWorkspace(tokens[0], args, tempDir)
		res.status(200).json(result)
	} catch (error) {
		next(error)
	} finally {
		if (tempDir) {
			try {
				fs.rmSync(tempDir, { recursive: true, force: true })
			} catch {
				// Best-effort cleanup
			}
		}
	}
})

export default router
