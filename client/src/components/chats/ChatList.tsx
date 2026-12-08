import backendApi from "@/api/backendApi"
import { useAppContext } from "@/context/AppContext"
import { useChatRoom } from "@/context/ChatContext"
import { SyntheticEvent, useEffect, useRef } from "react"
import { toast } from "react-hot-toast"
import { MdDelete } from "react-icons/md"

function ChatList() {
    const {
        messages,
        isNewMessage,
        setIsNewMessage,
        lastScrollHeight,
        setLastScrollHeight,
    } = useChatRoom()
    const { currentUser, currentRoom, currentRole } = useAppContext()
    const messagesContainerRef = useRef<HTMLDivElement | null>(null)
    const initialScrollHeightRef = useRef<number>(lastScrollHeight)

    const canModerate = currentRole === "ADMIN" || currentRole === "MODERATOR"

    const handleScroll = (e: SyntheticEvent) => {
        const container = e.target as HTMLDivElement
        setLastScrollHeight(container.scrollTop)
    }

    const handleDeleteMessage = async (messageId: string) => {
        if (!currentRoom) return
        try {
            await backendApi.delete(
                `/rooms/${encodeURIComponent(currentRoom.roomCode)}/messages/${encodeURIComponent(messageId)}`,
            )
        } catch {
            toast.error("Unable to delete message")
        }
    }

    useEffect(() => {
        if (messagesContainerRef.current && initialScrollHeightRef.current > 0) {
            messagesContainerRef.current.scrollTop = initialScrollHeightRef.current
        }
    }, [])

    useEffect(() => {
        if (!messagesContainerRef.current) return
        messagesContainerRef.current.scrollTop =
            messagesContainerRef.current.scrollHeight
    }, [messages])

    useEffect(() => {
        if (isNewMessage) {
            setIsNewMessage(false)
        }
    }, [isNewMessage, setIsNewMessage])

    return (
        <div
            className="flex-grow overflow-auto rounded-md bg-darkHover p-2"
            ref={messagesContainerRef}
            onScroll={handleScroll}
        >
            {messages.map((message) => {
                return (
                    <div
                        key={message.id}
                        className={
                            "mb-2 w-[85%] self-end break-words rounded-md bg-dark px-3 py-2" +
                            (message.username === currentUser.username
                                ? " ml-auto "
                                : "")
                        }
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-primary">
                                {message.username}
                            </span>
                            <div className="flex items-center gap-2">
                                <span className="text-xs text-white">
                                    {message.timestamp}
                                </span>
                                {canModerate && (
                                    <button
                                        type="button"
                                        onClick={() => handleDeleteMessage(message.id)}
                                        title="Delete message"
                                        className="text-slate-400 hover:text-danger"
                                    >
                                        <MdDelete size={14} />
                                    </button>
                                )}
                            </div>
                        </div>
                        <p className="py-1">{message.message}</p>
                    </div>
                )
            })}
        </div>
    )
}

export default ChatList
