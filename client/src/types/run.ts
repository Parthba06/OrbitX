interface Language {
    language: string
    version: string
    aliases: string[]
}

interface RunContext {
    input: string
    setInput: (input: string) => void
    output: string
    isRunning: boolean
    exitCode: number | null
    executionTimeMs: number | null
    isConsoleOpen: boolean
    setIsConsoleOpen: (open: boolean) => void
    clearOutput: () => void
    supportedLanguages: Language[]
    selectedLanguage: Language
    setSelectedLanguage: (language: Language) => void
    runCode: () => Promise<void>
}

export type { Language, RunContext }
