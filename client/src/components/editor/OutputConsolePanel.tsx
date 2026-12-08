import { useFileSystem } from "@/context/FileContext"
import { useRunCode } from "@/context/RunCodeContext"
import { ChangeEvent, useState } from "react"
import toast from "react-hot-toast"
import { LuCopy, LuPlay, LuTrash2, LuX } from "react-icons/lu"

function OutputConsolePanel() {
    const { activeFile } = useFileSystem()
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

    const [showStdin, setShowStdin] = useState(false)

    if (!isConsoleOpen) return null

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
                    <span className="font-semibold text-slate-200">
                        Output Console
                    </span>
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
                </div>

                <div className="flex items-center gap-2">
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

            {/* Optional Stdin + Output Split */}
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
        </section>
    )
}

export default OutputConsolePanel
