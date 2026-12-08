import backendApi from "@/api/backendApi"
import { ICopilotContext } from "@/types/copilot"
import { AxiosError } from "axios"
import { createContext, ReactNode, useContext, useState } from "react"
import toast from "react-hot-toast"

const CopilotContext = createContext<ICopilotContext | null>(null)

// eslint-disable-next-line react-refresh/only-export-components
export const useCopilot = () => {
    const context = useContext(CopilotContext)
    if (context === null) {
        throw new Error(
            "useCopilot must be used within a CopilotContextProvider",
        )
    }
    return context
}

const CopilotContextProvider = ({ children }: { children: ReactNode }) => {
    const [input, setInput] = useState<string>("")
    const [output, setOutput] = useState<string>("")
    const [isRunning, setIsRunning] = useState<boolean>(false)

    const generateCode = async () => {
        try {
            if (input.length === 0) {
                toast.error("Please write a prompt")
                return
            }

            toast.loading("Generating code...")
            setIsRunning(true)
            const response = await backendApi.post<{ code: string }>(
                "/copilot/generate",
                { prompt: input },
            )
            if (response.data?.code) {
                setOutput(response.data.code)
                toast.dismiss()
                toast.success("Code generated successfully")
            } else {
                toast.dismiss()
                toast.error("Failed to generate the code")
            }
            setIsRunning(false)
        } catch (error) {
            console.error(error)
            setIsRunning(false)
            toast.dismiss()
            const msg =
                error instanceof AxiosError
                    ? (error.response?.data as { error?: string } | undefined)?.error
                    : undefined
            toast.error(msg || "Failed to generate the code")
        }
    }

    return (
        <CopilotContext.Provider
            value={{
                setInput,
                output,
                isRunning,
                generateCode,
            }}
        >
            {children}
        </CopilotContext.Provider>
    )
}

export { CopilotContextProvider }
export default CopilotContext
