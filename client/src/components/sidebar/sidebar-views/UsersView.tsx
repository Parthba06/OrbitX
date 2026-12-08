import backendApi from "@/api/backendApi"
import Users from "@/components/common/Users"
import { useAppContext } from "@/context/AppContext"
import { useChatRoom } from "@/context/ChatContext"
import { useFileSystem } from "@/context/FileContext"
import { useSocket } from "@/context/SocketContext"
import useResponsive from "@/hooks/useResponsive"
import { USER_STATUS } from "@/types/user"
import toast from "react-hot-toast"
import { GoSignOut } from "react-icons/go"
import { IoShareOutline } from "react-icons/io5"
import { LuCopy, LuUserX } from "react-icons/lu"
import { useNavigate } from "react-router-dom"

function UsersView() {
    const navigate = useNavigate()
    const { viewHeight } = useResponsive()
    const {
        setStatus,
        setUsers,
        setCurrentUser,
        setDrawingData,
        currentRoom,
        setCurrentRoom,
        currentRole,
        setCurrentRole,
        roomMembers,
        setRoomMembers,
    } = useAppContext()
    const { setMessages } = useChatRoom()
    const { resetFileSystem } = useFileSystem()
    const { socket } = useSocket()

    const copyURL = async () => {
        const url = window.location.href
        try {
            await navigator.clipboard.writeText(url)
            toast.success("URL copied to clipboard")
        } catch (error) {
            toast.error("Unable to copy URL to clipboard")
            console.log(error)
        }
    }

    const shareURL = async () => {
        const url = window.location.href
        try {
            await navigator.share({ url })
        } catch (error) {
            toast.error("Unable to share URL")
            console.log(error)
        }
    }

    const handleModeratorRemove = async (userId: string, username: string) => {
        if (!currentRoom) return
        if (!confirm(`Remove ${username} from the room?`)) return
        try {
            await backendApi.delete(
                `/rooms/${encodeURIComponent(currentRoom.roomCode)}/members/${encodeURIComponent(userId)}`,
            )
            toast.success(`Removed ${username}`)
        } catch {
            toast.error("Unable to remove member")
        }
    }

    const leaveRoom = () => {
        socket.disconnect()
        setStatus(USER_STATUS.DISCONNECTED)
        setUsers([])
        setCurrentUser({ username: "", roomId: "" })
        setCurrentRoom(null)
        setCurrentRole(null)
        setRoomMembers([])
        setDrawingData(null)
        setMessages([])
        resetFileSystem()
        navigate("/", {
            replace: true,
        })
    }

    return (
        <div className="flex flex-col p-4" style={{ height: viewHeight }}>
            <div className="mb-2 flex items-center justify-between">
                <h1 className="view-title mb-0">Members</h1>
                {currentRole && (
                    <span className="rounded bg-primary/20 px-2 py-0.5 text-xs font-semibold text-primary">
                        {currentRole}
                    </span>
                )}
            </div>

            {currentRoom && (
                <div className="mb-2 rounded-md bg-darkHover px-3 py-2 text-xs">
                    <p className="font-semibold text-white">{currentRoom.name}</p>
                    <p className="font-mono text-primary">{currentRoom.roomCode}</p>
                </div>
            )}

            <Users />

            {currentRole === "MODERATOR" && (
                <div className="mb-2 max-h-28 overflow-y-auto rounded bg-darkHover p-2 text-xs">
                    <p className="mb-1 font-semibold text-slate-300">
                        Moderation (Members)
                    </p>
                    {roomMembers
                        .filter((m) => m.role === "MEMBER")
                        .map((m) => (
                            <div
                                key={m.id}
                                className="flex items-center justify-between py-0.5"
                            >
                                <span>{m.username}</span>
                                <button
                                    type="button"
                                    onClick={() =>
                                        handleModeratorRemove(
                                            m.userId,
                                            m.username,
                                        )
                                    }
                                    className="flex items-center gap-1 rounded bg-danger px-1.5 py-0.5 text-[10px] text-white"
                                >
                                    <LuUserX size={10} /> Remove
                                </button>
                            </div>
                        ))}
                </div>
            )}

            <div className="flex flex-col items-center gap-4 pt-2">
                <div className="flex w-full gap-4">
                    <button
                        className="flex flex-grow items-center justify-center rounded-md bg-white p-3 text-black"
                        onClick={shareURL}
                        title="Share Link"
                    >
                        <IoShareOutline size={26} />
                    </button>
                    <button
                        className="flex flex-grow items-center justify-center rounded-md bg-white p-3 text-black"
                        onClick={copyURL}
                        title="Copy Link"
                    >
                        <LuCopy size={22} />
                    </button>
                    <button
                        className="flex flex-grow items-center justify-center rounded-md bg-primary p-3 text-black"
                        onClick={leaveRoom}
                        title="Leave room"
                    >
                        <GoSignOut size={22} />
                    </button>
                </div>
            </div>
        </div>
    )
}

export default UsersView
