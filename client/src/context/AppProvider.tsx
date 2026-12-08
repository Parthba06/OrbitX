import { ReactNode } from "react"
import { AppContextProvider } from "./AppContext"
import { AuthContextProvider } from "./AuthContext"
import { ChatContextProvider } from "./ChatContext"
import { CopilotContextProvider } from "./CopilotContext"
import { FileContextProvider } from "./FileContext"
import { RunCodeContextProvider } from "./RunCodeContext"
import { SettingContextProvider } from "./SettingContext"
import { SocketProvider } from "./SocketContext"
import { ViewContextProvider } from "./ViewContext"

function AppProvider({ children }: { children: ReactNode }) {
    return (
        <AuthContextProvider>
            <AppContextProvider>
                <SocketProvider>
                    <SettingContextProvider>
                        <ViewContextProvider>
                            <FileContextProvider>
                                <CopilotContextProvider>
                                    <RunCodeContextProvider>
                                        <ChatContextProvider>
                                            {children}
                                        </ChatContextProvider>
                                    </RunCodeContextProvider>
                                </CopilotContextProvider>
                            </FileContextProvider>
                        </ViewContextProvider>
                    </SettingContextProvider>
                </SocketProvider>
            </AppContextProvider>
        </AuthContextProvider>
    )
}

export default AppProvider
