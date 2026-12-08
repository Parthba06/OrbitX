import { execFileSync, spawn } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import ts from "typescript"
import { env } from "../config/env"

export interface SupportedRuntime {
	language: string
	version: string
	aliases: string[]
}

export interface ExecuteCodeRequest {
	language: string
	version?: string
	files: Array<{ name?: string; content: string }>
	stdin?: string
}

export interface ExecuteStageResult {
	stdout: string
	stderr: string
	code: number
	signal: string | null
}

export interface ExecuteCodeResponse {
	language: string
	version: string
	compile?: ExecuteStageResult
	run: ExecuteStageResult & { durationMs: number }
}

const MAX_CODE_BYTES = 512 * 1024
const MAX_STDIN_BYTES = 64 * 1024
const MAX_OUTPUT_BYTES = 128 * 1024
const EXECUTION_TIMEOUT_MS = 10_000
const COMPILE_TIMEOUT_MS = 15_000

function probeVersion(cmd: string, args: string[]): string | null {
	try {
		const out = execFileSync(cmd, args, {
			encoding: "utf8",
			timeout: 3000,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		})
		const line = out.trim().split(/\r?\n/)[0] || ""
		return line.replace(/^[^\d]*/, "").trim() || "installed"
	} catch (error) {
		const err = error as { stderr?: string | Buffer; stdout?: string | Buffer }
		const combined = `${err.stdout || ""}${err.stderr || ""}`.trim()
		if (combined) {
			const match = combined.match(/\d+(?:\.\d+){0,2}/)
			return match ? match[0] : "installed"
		}
		return null
	}
}

let cachedRuntimes: SupportedRuntime[] | null = null
let cachedRemoteRuntimes: { items: SupportedRuntime[]; expiresAt: number } | null = null

function getPistonHeaders(): Record<string, string> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
	}
	if (env.PISTON_API_KEY && env.PISTON_API_KEY.trim().length > 0) {
		headers.Authorization = `Bearer ${env.PISTON_API_KEY.trim()}`
	}
	return headers
}

export async function getAvailableRuntimes(): Promise<SupportedRuntime[]> {
	if (env.PISTON_API_URL && env.PISTON_API_URL.trim().length > 0) {
		if (cachedRemoteRuntimes && Date.now() < cachedRemoteRuntimes.expiresAt) {
			return cachedRemoteRuntimes.items
		}
		const baseUrl = env.PISTON_API_URL.trim().replace(/\/+$/, "")
		const res = await fetch(`${baseUrl}/runtimes`, {
			headers: getPistonHeaders(),
			signal: AbortSignal.timeout(8000),
		})
		if (!res.ok) {
			throw new Error(`Piston runtimes API error: ${res.status}`)
		}
		const items = (await res.json()) as SupportedRuntime[]
		cachedRemoteRuntimes = {
			items,
			expiresAt: Date.now() + 5 * 60 * 1000,
		}
		return items
	}

	if (cachedRuntimes) return cachedRuntimes

	const runtimes: SupportedRuntime[] = []
	const nodeVer = process.version.replace(/^v/, "")
	runtimes.push({
		language: "javascript",
		version: nodeVer,
		aliases: ["js", "mjs", "cjs", "node"],
	})
	runtimes.push({
		language: "typescript",
		version: ts.version,
		aliases: ["ts", "tsx"],
	})

	const pyVer = probeVersion("python", ["--version"])
	if (pyVer) {
		runtimes.push({
			language: "python",
			version: pyVer,
			aliases: ["py", "python3"],
		})
	}

	const javaVer = probeVersion("javac", ["-version"])
	if (javaVer) {
		runtimes.push({
			language: "java",
			version: javaVer,
			aliases: ["java"],
		})
	}

	const cppVer = probeVersion("g++", ["--version"])
	if (cppVer) {
		runtimes.push({
			language: "c++",
			version: cppVer,
			aliases: ["cpp", "cc", "cxx", "g++"],
		})
	}

	const cVer = probeVersion("gcc", ["--version"])
	if (cVer) {
		runtimes.push({
			language: "c",
			version: cVer,
			aliases: ["c", "gcc"],
		})
	}

	cachedRuntimes = runtimes
	return runtimes
}

function normalizeLanguage(raw: string): string {
	const lower = raw.trim().toLowerCase()
	if (["js", "javascript", "node", "mjs", "cjs"].includes(lower)) return "javascript"
	if (["ts", "typescript", "tsx"].includes(lower)) return "typescript"
	if (["py", "python", "python3"].includes(lower)) return "python"
	if (["java"].includes(lower)) return "java"
	if (["c++", "cpp", "cc", "cxx", "g++"].includes(lower)) return "c++"
	if (["c", "gcc"].includes(lower)) return "c"
	return lower
}

function detectJavaClassName(code: string, fallbackFileName?: string): string {
	const publicClassMatch = code.match(/public\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/)
	if (publicClassMatch) return publicClassMatch[1]

	const anyClassMatch = code.match(/class\s+([A-Za-z_][A-Za-z0-9_]*)/)
	if (anyClassMatch) return anyClassMatch[1]

	if (fallbackFileName) {
		const base = path.basename(fallbackFileName, path.extname(fallbackFileName))
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(base)) return base
	}
	return "Main"
}

function runProcess(
	command: string,
	args: string[],
	cwd: string,
	stdinText: string,
	timeoutMs: number,
): Promise<ExecuteStageResult & { durationMs: number }> {
	return new Promise((resolve) => {
		const startedAt = Date.now()
		let stdout = ""
		let stderr = ""
		let truncated = false
		let timedOut = false

		const child = spawn(command, args, {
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
			try {
				child.kill("SIGKILL")
			} catch {
				// Ignore kill error
			}
		}, timeoutMs)

		child.stdout.on("data", (chunk: Buffer) => {
			if (stdout.length >= MAX_OUTPUT_BYTES) {
				truncated = true
				return
			}
			stdout += chunk.toString("utf8").slice(0, MAX_OUTPUT_BYTES - stdout.length)
		})

		child.stderr.on("data", (chunk: Buffer) => {
			if (stderr.length >= MAX_OUTPUT_BYTES) {
				truncated = true
				return
			}
			stderr += chunk.toString("utf8").slice(0, MAX_OUTPUT_BYTES - stderr.length)
		})

		child.on("error", (err) => {
			clearTimeout(timer)
			resolve({
				stdout,
				stderr: stderr || err.message,
				code: 1,
				signal: null,
				durationMs: Date.now() - startedAt,
			})
		})

		child.on("close", (code, signal) => {
			clearTimeout(timer)
			if (timedOut) {
				stderr = `${stderr}\nExecution timed out after ${timeoutMs / 1000}s.`.trim()
			} else if (truncated) {
				stdout = `${stdout}\n[Output truncated at 128KB]`
			}
			resolve({
				stdout,
				stderr,
				code: typeof code === "number" ? code : timedOut ? 124 : 1,
				signal: signal ?? null,
				durationMs: Date.now() - startedAt,
			})
		})

		if (stdinText.length > 0) {
			child.stdin.write(stdinText)
		}
		child.stdin.end()
	})
}

export async function executeCodeLocally(
	input: ExecuteCodeRequest,
): Promise<ExecuteCodeResponse> {
	const mainFile = input.files[0]
	if (!mainFile || typeof mainFile.content !== "string") {
		throw new Error("No source file content provided")
	}
	if (Buffer.byteLength(mainFile.content, "utf8") > MAX_CODE_BYTES) {
		throw new Error("Source file exceeds 512KB execution limit")
	}
	const stdin = typeof input.stdin === "string" ? input.stdin : ""
	if (Buffer.byteLength(stdin, "utf8") > MAX_STDIN_BYTES) {
		throw new Error("Standard input exceeds 64KB limit")
	}

	if (env.PISTON_API_URL && env.PISTON_API_URL.trim().length > 0) {
		const baseUrl = env.PISTON_API_URL.trim().replace(/\/+$/, "")
		const startedAt = Date.now()
		const res = await fetch(`${baseUrl}/execute`, {
			method: "POST",
			headers: getPistonHeaders(),
			body: JSON.stringify({
				language: input.language,
				version: input.version || "*",
				files: input.files.map((f) => ({
					name: f.name || "main",
					content: f.content,
				})),
				stdin,
			}),
			signal: AbortSignal.timeout(15_000),
		})
		if (!res.ok) {
			throw new Error(`Piston execution service failed (${res.status})`)
		}
		const remote = (await res.json()) as ExecuteCodeResponse
		return {
			...remote,
			run: {
				...remote.run,
				durationMs: remote.run?.durationMs ?? Date.now() - startedAt,
			},
		}
	}

	const lang = normalizeLanguage(input.language)
	const runtimes = await getAvailableRuntimes()
	const runtime = runtimes.find((r) => r.language === lang)
	if (!runtime) {
		throw new Error(`Unsupported or unavailable language runtime: ${input.language}`)
	}

	const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbitx-run-"))

	try {
		if (lang === "javascript") {
			const filePath = path.join(workDir, "main.js")
			fs.writeFileSync(filePath, mainFile.content, "utf8")
			const run = await runProcess(
				process.execPath,
				[filePath],
				workDir,
				stdin,
				EXECUTION_TIMEOUT_MS,
			)
			return { language: lang, version: runtime.version, run }
		}

		if (lang === "typescript") {
			const transpiled = ts.transpileModule(mainFile.content, {
				compilerOptions: {
					module: ts.ModuleKind.CommonJS,
					target: ts.ScriptTarget.ES2022,
					esModuleInterop: true,
				},
				reportDiagnostics: true,
			})

			if (transpiled.diagnostics && transpiled.diagnostics.length > 0) {
				const diagText = transpiled.diagnostics
					.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
					.join("\n")
				return {
					language: lang,
					version: runtime.version,
					compile: {
						stdout: "",
						stderr: diagText,
						code: 1,
						signal: null,
					},
					run: {
						stdout: "",
						stderr: diagText,
						code: 1,
						signal: null,
						durationMs: 0,
					},
				}
			}

			const filePath = path.join(workDir, "main.js")
			fs.writeFileSync(filePath, transpiled.outputText, "utf8")
			const run = await runProcess(
				process.execPath,
				[filePath],
				workDir,
				stdin,
				EXECUTION_TIMEOUT_MS,
			)
			return { language: lang, version: runtime.version, run }
		}

		if (lang === "python") {
			const filePath = path.join(workDir, "main.py")
			fs.writeFileSync(filePath, mainFile.content, "utf8")
			const run = await runProcess(
				"python",
				["-u", filePath],
				workDir,
				stdin,
				EXECUTION_TIMEOUT_MS,
			)
			return { language: lang, version: runtime.version, run }
		}

		if (lang === "java") {
			const className = detectJavaClassName(mainFile.content, mainFile.name)
			const filePath = path.join(workDir, `${className}.java`)
			fs.writeFileSync(filePath, mainFile.content, "utf8")
			const compile = await runProcess(
				"javac",
				[filePath],
				workDir,
				"",
				COMPILE_TIMEOUT_MS,
			)
			if (compile.code !== 0) {
				return {
					language: lang,
					version: runtime.version,
					compile,
					run: {
						stdout: "",
						stderr: compile.stderr || "Java compilation failed",
						code: compile.code,
						signal: compile.signal,
						durationMs: compile.durationMs,
					},
				}
			}
			const run = await runProcess(
				"java",
				["-cp", workDir, className],
				workDir,
				stdin,
				EXECUTION_TIMEOUT_MS,
			)
			return { language: lang, version: runtime.version, compile, run }
		}

		if (lang === "c" || lang === "c++") {
			const ext = lang === "c" ? "c" : "cpp"
			const compiler = lang === "c" ? "gcc" : "g++"
			const srcPath = path.join(workDir, `main.${ext}`)
			const outExe = path.join(
				workDir,
				process.platform === "win32" ? "main.exe" : "main.out",
			)
			fs.writeFileSync(srcPath, mainFile.content, "utf8")
			const args =
				lang === "c++"
					? ["-std=c++14", srcPath, "-o", outExe]
					: [srcPath, "-o", outExe]
			const compile = await runProcess(
				compiler,
				args,
				workDir,
				"",
				COMPILE_TIMEOUT_MS,
			)
			if (compile.code !== 0) {
				return {
					language: lang,
					version: runtime.version,
					compile,
					run: {
						stdout: "",
						stderr: compile.stderr || `${compiler} compilation failed`,
						code: compile.code,
						signal: compile.signal,
						durationMs: compile.durationMs,
					},
				}
			}
			const run = await runProcess(
				outExe,
				[],
				workDir,
				stdin,
				EXECUTION_TIMEOUT_MS,
			)
			return { language: lang, version: runtime.version, compile, run }
		}

		throw new Error(`Unsupported language: ${input.language}`)
	} finally {
		try {
			fs.rmSync(workDir, { recursive: true, force: true })
		} catch {
			// Best-effort temp cleanup
		}
	}
}
