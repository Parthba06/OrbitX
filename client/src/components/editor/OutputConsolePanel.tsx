import backendApi from "@/api/backendApi"
import { useAppContext } from "@/context/AppContext"
import { useFileSystem } from "@/context/FileContext"
import { useRunCode } from "@/context/RunCodeContext"
import { FileSystemItem } from "@/types/file"
import { AxiosError } from "axios"
import { ChangeEvent, FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react"
import toast from "react-hot-toast"
import { LuCopy, LuPlay, LuTerminal, LuTrash2, LuX } from "react-icons/lu"

interface TerminalEntry {
    id: string
    prompt: string
    command: string
    stdout?: string
    stderr?: string
}

function collectWorkspaceFiles(
    node: FileSystemItem,
    prefix = "",
): Array<{ name: string; content: string }> {
    if (node.type === "file") {
        return [{ name: prefix ? `${prefix}/${node.name}` : node.name, content: node.content || "" }]
    }
    const items: Array<{ name: string; content: string }> = []
    for (const child of node.children || []) {
        const nextPrefix = node.id === "root" || !prefix ? (node.id === "root" ? "" : node.name) : `${prefix}/${node.name}`
        if (child.type === "file") {
            items.push({
                name: nextPrefix ? `${nextPrefix}/${child.name}` : child.name,
                content: child.content || "",
            })
        } else {
            items.push(...collectWorkspaceFiles(child, nextPrefix))
        }
    }
    return items
}

function OutputConsolePanel() {
    const { currentRoom } = useAppContext()
    const { activeFile, fileStructure } = useFileSystem()
    const {
        input,
        setInput,
        output,
        isRunning,
        exitCode,
        executionTimeMs,
        isConsoleOpen,
        setIsConsoleOpen,
        clearOutput,
        supportedLanguages,
        selectedLanguage,
        setSelectedLanguage,
        runCode,
    } = useRunCode()

    const [activeTab, setActiveTab] = useState<"output" | "terminal">("output")
    const [showStdin, setShowStdin] = useState(false)
    const [terminalInput, setTerminalInput] = useState("")
    const [terminalRunning, setTerminalRunning] = useState(false)
    const [terminalHistory, setTerminalHistory] = useState<TerminalEntry[]>([
        {
            id: "welcome",
            prompt: "",
            command: "",
            stdout: "OrbitX Workspace Terminal ready. Type 'help' for commands (e.g., ls, cat <file>, node <file>, python <file>).",
        },
    ])
    const [commandHistory, setCommandHistory] = useState<string[]>([])
    const [historyIndex, setHistoryIndex] = useState<number>(-1)
    const terminalBottomRef = useRef<HTMLDivElement | null>(null)

    useEffect(() => {
        if (activeTab === "terminal") {
            terminalBottomRef.current?.scrollIntoView({ behavior: "smooth" })
        }
    }, [activeTab, terminalHistory])

    if (!isConsoleOpen) return null

    const promptLabel = `orbitx@${currentRoom?.roomCode || "local"}:~$`

    const handleTerminalSubmit = async (e: FormEvent) => {
        e.preventDefault()
        const cmd = terminalInput.trim()
        if (!cmd || terminalRunning) return

        setTerminalInput("")
        setCommandHistory((prev) => [cmd, ...prev.slice(0, 49)])
        setHistoryIndex(-1)

        if (cmd.toLowerCase() === "clear" || cmd.toLowerCase() === "cls") {
            setTerminalHistory([])
            return
        }

        setTerminalRunning(true)
        const entryId = `${Date.now()}-${Math.random()}`
        try {
            const payload = currentRoom?.roomCode
                ? { roomCode: currentRoom.roomCode, command: cmd }
                : { command: cmd, files: collectWorkspaceFiles(fileStructure) }
            const res = await backendApi.post<{
                stdout: string
                stderr: string
                exitCode: number
            }>("/terminal/exec", payload)

            setTerminalHistory((prev) => [
                ...prev,
                {
                    id: entryId,
                    prompt: promptLabel,
                    command: cmd,
                    stdout: res.data.stdout,
                    stderr: res.data.stderr,
                },
            ])
        } catch (err) {
            const msg =
                err instanceof AxiosError
                    ? (err.response?.data as { error?: string } | undefined)?.error ||
                      err.message
                    : "Terminal command failed"
            setTerminalHistory((prev) => [
                ...prev,
                {
                    id: entryId,
                    prompt: promptLabel,
                    command: cmd,
                    stderr: msg,
                },
            ])
        } finally {
            setTerminalRunning(false)
        }
    }

    const handleTerminalKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "ArrowUp") {
            e.preventDefault()
            if (commandHistory.length === 0) return
            const nextIdx = Math.min(historyIndex + 1, commandHistory.length - 1)
            setHistoryIndex(nextIdx)
            setTerminalInput(commandHistory[nextIdx])
        } else if (e.key === "ArrowDown") {
            e.preventDefault()
            if (historyIndex <= 0) {
                setHistoryIndex(-1)
                setTerminalInput("")
            } else {
                const nextIdx = historyIndex - 1
                setHistoryIndex(nextIdx)
                setTerminalInput(commandHistory[nextIdx])
            }
        }
    }

    const handleLanguageChange = (e: ChangeEvent<HTMLSelectElement>) => {
        try {
            const lang = JSON.parse(e.target.value)
            setSelectedLanguage(lang)
        } catch {
            // Ignore empty option
        }
    }

    const handleCopy = async () => {
        if (!output) return
        try {
            await navigator.clipboard.writeText(output)
            toast.success("Output copied")
        } catch {
            toast.error("Copy failed")
        }
    }

    const sortedRuntimes = [...supportedLanguages].sort((a, b) =>
        a.language.localeCompare(b.language),
    )

    return (
        <section className="flex h-56 min-h-[180px] w-full flex-col border-t border-slate-700 bg-[#14171c] text-xs text-white">
            {/* Console Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-dark px-3 py-1.5">
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setActiveTab("output")}
                        className={`rounded px-2 py-1 font-semibold transition ${
                            activeTab === "output"
                                ? "bg-darkHover text-white"
                                : "text-slate-400 hover:text-slate-200"
                        }`}
                    >
                        Output Console
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab("terminal")}
                        className={`flex items-center gap-1 rounded px-2 py-1 font-semibold transition ${
                            activeTab === "terminal"
                                ? "bg-darkHover text-white"
                                : "text-slate-400 hover:text-slate-200"
                        }`}
                    >
                        <LuTerminal size={13} /> Terminal
                    </button>
                    {activeTab === "output" && (
                        <>
                            <select
                                aria-label="Runtime language"
                                value={
                                    selectedLanguage.language
                                        ? JSON.stringify(selectedLanguage)
                                        : ""
                                }
                                onChange={handleLanguageChange}
                                className="rounded border border-slate-700 bg-darkHover px-2 py-1 text-xs text-white outline-none"
                            >
                                {!selectedLanguage.language && (
                                    <option value="">Select Runtime...</option>
                                )}
                                {sortedRuntimes.map((lang) => (
                                    <option
                                        key={`${lang.language}-${lang.version}`}
                                        value={JSON.stringify(lang)}
                                    >
                                        {lang.language} ({lang.version})
                                    </option>
                                ))}
                            </select>

                            {isRunning && (
                                <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[11px] text-amber-300">
                                    Running...
                                </span>
                            )}
                            {!isRunning && exitCode !== null && (
                                <span
                                    className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                                        exitCode === 0
                                            ? "bg-emerald-500/20 text-emerald-300"
                                            : "bg-red-500/20 text-red-300"
                                    }`}
                                >
                                    Exit {exitCode}
                                    {executionTimeMs !== null ? ` • ${executionTimeMs}ms` : ""}
                                </span>
                            )}
                        </>
                    )}
                </div>

                <div className="flex items-center gap-2">
                    {activeTab === "output" ? (
                        <>
                            <button
                                type="button"
                                onClick={() => setShowStdin((prev) => !prev)}
                                className={`rounded border px-2 py-1 text-[11px] ${
                                    showStdin
                                        ? "border-primary/60 bg-primary/15 text-primary"
                                        : "border-slate-700 text-slate-300 hover:bg-darkHover"
                                }`}
                            >
                                Stdin
                            </button>
                            <button
                                type="button"
                                onClick={runCode}
                                disabled={isRunning || !activeFile}
                                className="flex items-center gap-1 rounded bg-primary px-2.5 py-1 font-semibold text-black disabled:opacity-50"
                            >
                                <LuPlay size={12} /> Run
                            </button>
                            <button
                                type="button"
                                onClick={handleCopy}
                                title="Copy Output"
                                className="rounded p-1 text-slate-300 hover:bg-darkHover hover:text-white"
                            >
                                <LuCopy size={14} />
                            </button>
                            <button
                                type="button"
                                onClick={clearOutput}
                                title="Clear Output"
                                className="rounded p-1 text-slate-300 hover:bg-darkHover hover:text-white"
                            >
                                <LuTrash2 size={14} />
                            </button>
                        </>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setTerminalHistory([])}
                            title="Clear Terminal"
                            className="rounded p-1 text-slate-300 hover:bg-darkHover hover:text-white"
                        >
                            <LuTrash2 size={14} />
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setIsConsoleOpen(false)}
                        title="Close Console"
                        className="rounded p-1 text-slate-300 hover:bg-darkHover hover:text-white"
                    >
                        <LuX size={15} />
                    </button>
                </div>
            </div>

            {activeTab === "output" ? (
                /* Optional Stdin + Output Split */
                <div className="flex flex-1 overflow-hidden">
                    {showStdin && (
                        <div className="flex w-1/3 min-w-[160px] flex-col border-r border-slate-800 p-2">
                            <span className="mb-1 text-[11px] font-medium text-slate-400">
                                Standard Input (stdin)
                            </span>
                            <textarea
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                placeholder="Type program input here..."
                                className="flex-1 resize-none rounded bg-darkHover p-2 font-mono text-xs text-white outline-none"
                            />
                        </div>
                    )}
                    <div className="flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed">
                        {output ? (
                            <pre className="whitespace-pre-wrap break-words text-slate-100">
                                {output}
                            </pre>
                        ) : (
                            <p className="text-slate-500">
                                Click <strong>Run</strong> to execute{" "}
                                {activeFile?.name || "your code"}.
                            </p>
                        )}
                    </div>
                </div>
            ) : (
                /* Workspace Terminal */
                <div className="flex flex-1 flex-col overflow-hidden font-mono text-xs">
                    <div className="flex-1 space-y-2 overflow-auto p-3 leading-relaxed">
                        {terminalHistory.map((entry) => (
                            <div key={entry.id} className="space-y-1">
                                {entry.command && (
                                    <div className="flex items-center gap-2">
                                        <span className="text-emerald-400">{entry.prompt}</span>
                                        <span className="text-white">{entry.command}</span>
                                    </div>
                                )}
                                {entry.stdout && (
                                    <pre className="whitespace-pre-wrap break-words text-slate-200">
                                        {entry.stdout}
                                    </pre>
                                )}
                                {entry.stderr && (
                                    <pre className="whitespace-pre-wrap break-words text-red-400">
                                        {entry.stderr}
                                    </pre>
                                )}
                            </div>
                        ))}
                        <div ref={terminalBottomRef} />
                    </div>
                    <form
                        onSubmit={handleTerminalSubmit}
                        className="flex items-center gap-2 border-t border-slate-800 bg-dark px-3 py-1.5"
                    >
                        <span className="shrink-0 text-emerald-400">{promptLabel}</span>
                        <input
                            type="text"
                            value={terminalInput}
                            onChange={(e) => setTerminalInput(e.target.value)}
                            onKeyDown={handleTerminalKeyDown}
                            disabled={terminalRunning}
                            placeholder={
                                terminalRunning
                                    ? "Running..."
                                    : "Enter command (help, ls, cat <file>, node <file>, python <file>)"
                            }
                            className="flex-1 bg-transparent text-white outline-none placeholder:text-slate-500"
                        />
                    </form>
                </div>
            )}
        </section>
    )
}

export default OutputConsolePanel
