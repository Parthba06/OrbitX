import backendApi from "@/api/backendApi"
import { Language, RunContext as RunContextType } from "@/types/run"
import { AxiosError } from "axios"
import langMap from "lang-map"
import {
    ReactNode,
    createContext,
    useCallback,
    useContext,
    useEffect,
    useState,
} from "react"
import toast from "react-hot-toast"
import { useAppContext } from "./AppContext"
import { useAuth } from "./AuthContext"
import { useFileSystem } from "./FileContext"

const RunCodeContext = createContext<RunContextType | null>(null)

export const useRunCode = () => {
    const context = useContext(RunCodeContext)
    if (context === null) {
        throw new Error(
            "useRunCode must be used within a RunCodeContextProvider",
        )
    }
    return context
}

interface ExecuteApiResponse {
    language: string
    version: string
    compile?: {
        stdout: string
        stderr: string
        code: number
    }
    run?: {
        stdout: string
        stderr: string
        code: number
        durationMs?: number
    }
}

const RunCodeContextProvider = ({ children }: { children: ReactNode }) => {
    const { activeFile } = useFileSystem()
    const { currentRoom } = useAppContext()
    const { user: authUser } = useAuth()
    const [input, setInput] = useState<string>("")
    const [output, setOutput] = useState<string>("")
    const [isRunning, setIsRunning] = useState<boolean>(false)
    const [exitCode, setExitCode] = useState<number | null>(null)
    const [executionTimeMs, setExecutionTimeMs] = useState<number | null>(null)
    const [isConsoleOpen, setIsConsoleOpen] = useState<boolean>(false)
    const [supportedLanguages, setSupportedLanguages] = useState<Language[]>([])
    const [selectedLanguage, setSelectedLanguage] = useState<Language>({
        language: "",
        version: "",
        aliases: [],
    })

    useEffect(() => {
        if (!authUser) {
            setSupportedLanguages([])
            return
        }

        const fetchSupportedLanguages = async () => {
            try {
                const response = await backendApi.get<Language[]>("/runtimes")
                const runtimeData = response.data
                if (!Array.isArray(runtimeData)) {
                    throw new Error("Runtime API returned an invalid response")
                }
                setSupportedLanguages(runtimeData)
            } catch (error) {
                console.error("Failed to fetch supported runtimes:", error)
            }
        }

        fetchSupportedLanguages()
    }, [authUser])

    // Auto-select runtime matching the active file extension
    useEffect(() => {
        if (supportedLanguages.length === 0 || !activeFile?.name) return

        const extension = activeFile.name.split(".").pop()?.toLowerCase()
        if (extension) {
            const languageNames = langMap.languages(extension) || []
            const matched = supportedLanguages.find(
                (lang) =>
                    lang.aliases.includes(extension) ||
                    languageNames.includes(lang.language.toLowerCase()),
            )
            if (matched) {
                setSelectedLanguage(matched)
                return
            }
        }
        setSelectedLanguage({ language: "", version: "", aliases: [] })
    }, [activeFile?.name, supportedLanguages])

    const clearOutput = useCallback(() => {
        setOutput("")
        setExitCode(null)
        setExecutionTimeMs(null)
    }, [])

    const runCode = useCallback(async () => {
        if (!activeFile) {
            toast.error("Please open a file to run")
            return
        }
        if (!selectedLanguage.language) {
            setIsConsoleOpen(true)
            toast.error("Please select a supported language runtime")
            return
        }

        const loadingToast = toast.loading(
            `Running ${activeFile.name} (${selectedLanguage.language})...`,
        )
        setIsConsoleOpen(true)
        setIsRunning(true)
        setExitCode(null)
        setExecutionTimeMs(null)

        try {
            const response = await backendApi.post<ExecuteApiResponse>(
                "/execute",
                {
                    roomCode: currentRoom?.roomCode,
                    language: selectedLanguage.language,
                    version: selectedLanguage.version,
                    files: [
                        {
                            name: activeFile.name,
                            content: activeFile.content ?? "",
                        },
                    ],
                    stdin: input,
                },
            )

            const data = response.data
            const compileErr = data.compile?.stderr?.trim()
            const runStdout = data.run?.stdout || ""
            const runStderr = data.run?.stderr?.trim()

            if (compileErr && data.compile?.code !== 0) {
                setOutput(compileErr)
                setExitCode(data.compile?.code ?? 1)
            } else if (runStderr) {
                setOutput(
                    runStdout ? `${runStdout}\n${runStderr}` : runStderr,
                )
                setExitCode(data.run?.code ?? 1)
            } else {
                setOutput(runStdout || "(Program exited with no output)")
                setExitCode(data.run?.code ?? 0)
            }

            setExecutionTimeMs(data.run?.durationMs ?? null)
            toast.dismiss(loadingToast)
        } catch (error) {
            toast.dismiss(loadingToast)
            const err = error as AxiosError<{ error?: string }>
            const message =
                err.response?.data?.error || "Failed to execute code"
            setOutput(`Execution error: ${message}`)
            setExitCode(1)
            toast.error(message)
        } finally {
            setIsRunning(false)
        }
    }, [activeFile, currentRoom?.roomCode, input, selectedLanguage])

    return (
        <RunCodeContext.Provider
            value={{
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
            }}
        >
            {children}
        </RunCodeContext.Provider>
    )
}

export { RunCodeContextProvider }
export default RunCodeContext
