import { ChatContext as ChatContextType, ChatMessage } from "@/types/chat"
import { SocketEvent } from "@/types/socket"
import { formatDate } from "@/utils/formateDate"
import {
    ReactNode,
    createContext,
    useContext,
    useEffect,
    useState,
} from "react"
import { useSocket } from "./SocketContext"

const ChatContext = createContext<ChatContextType | null>(null)

export const useChatRoom = (): ChatContextType => {
    const context = useContext(ChatContext)
    if (!context) {
        throw new Error("useChatRoom must be used within a ChatContextProvider")
    }
    return context
}

function ChatContextProvider({ children }: { children: ReactNode }) {
    const { socket } = useSocket()
    const [messages, setMessages] = useState<ChatMessage[]>([])
    const [isNewMessage, setIsNewMessage] = useState<boolean>(false)
    const [lastScrollHeight, setLastScrollHeight] = useState<number>(0)

    useEffect(() => {
        const handleRoomStateSync = ({
            chatHistory,
        }: {
            chatHistory?: Array<{
                id: string
                username: string
                message: string
                timestamp: string
            }>
        }) => {
            if (!Array.isArray(chatHistory)) return
            setMessages(
                chatHistory.map((m) => ({
                    id: m.id,
                    username: m.username,
                    message: m.message,
                    timestamp: formatDate(m.timestamp),
                })),
            )
            setIsNewMessage(false)
        }

        const handleReceiveMessage = ({
            message,
        }: {
            message: ChatMessage
        }) => {
            const formatted: ChatMessage = {
                ...message,
                timestamp: formatDate(message.timestamp),
            }
            setMessages((prev) =>
                prev.some((m) => m.id === formatted.id)
                    ? prev
                    : [...prev, formatted],
            )
            setIsNewMessage(true)
        }

        const handleMessageDeleted = ({
            messageId,
        }: {
            messageId: string
        }) => {
            setMessages((prev) => prev.filter((m) => m.id !== messageId))
        }

        socket.on(SocketEvent.ROOM_STATE_SYNC, handleRoomStateSync)
        socket.on(SocketEvent.NEW_MESSAGE, handleReceiveMessage)
        socket.on(SocketEvent.MESSAGE_DELETED, handleMessageDeleted)
        return () => {
            socket.off(SocketEvent.ROOM_STATE_SYNC, handleRoomStateSync)
            socket.off(SocketEvent.NEW_MESSAGE, handleReceiveMessage)
            socket.off(SocketEvent.MESSAGE_DELETED, handleMessageDeleted)
        }
    }, [socket])

    return (
        <ChatContext.Provider
            value={{
                messages,
                setMessages,
                isNewMessage,
                setIsNewMessage,
                lastScrollHeight,
                setLastScrollHeight,
            }}
        >
            {children}
        </ChatContext.Provider>
    )
}

export { ChatContextProvider }
export default ChatContext
