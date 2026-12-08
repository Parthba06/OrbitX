import backendApi from "@/api/backendApi"
import { useAppContext } from "@/context/AppContext"
import { USER_STATUS } from "@/types/user"
import { toast } from "react-hot-toast"
import { LuClock, LuLock, LuShieldAlert, LuXCircle } from "react-icons/lu"
import { useNavigate } from "react-router-dom"

interface WaitingRoomPageProps {
    roomCode: string
    pendingRequestId?: string | null
}

function WaitingRoomPage({ roomCode, pendingRequestId }: WaitingRoomPageProps) {
    const navigate = useNavigate()
    const {
        status,
        setStatus,
        currentRoom,
        accessStatusMessage,
        setAccessStatusMessage,
    } = useAppContext()

    const handleCancelRequest = async () => {
        if (!pendingRequestId) {
            setStatus(USER_STATUS.INITIAL)
            navigate("/", { replace: true })
            return
        }
        try {
            await backendApi.post(
                `/rooms/${encodeURIComponent(roomCode)}/join-requests/${encodeURIComponent(pendingRequestId)}/revoke`,
            )
            toast.success("Access request cancelled")
            setStatus(USER_STATUS.INITIAL)
            setAccessStatusMessage(null)
            navigate("/", { replace: true })
        } catch {
            navigate("/", { replace: true })
        }
    }

    const handleBackHome = () => {
        setStatus(USER_STATUS.INITIAL)
        setAccessStatusMessage(null)
        navigate("/", { replace: true })
    }

    const isPending = status === USER_STATUS.WAITING_APPROVAL
    const isRejected = status === USER_STATUS.ACCESS_REJECTED
    const isClosed = status === USER_STATUS.ROOM_CLOSED

    return (
        <div className="flex h-screen min-h-screen flex-col items-center justify-center bg-dark px-4 text-center text-white">
            <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-xl border border-darkHover bg-darkHover/60 p-8 shadow-xl">
                {isPending ? (
                    <LuClock className="animate-pulse text-primary" size={48} />
                ) : isClosed ? (
                    <LuLock className="text-amber-400" size={48} />
                ) : isRejected ? (
                    <LuXCircle className="text-danger" size={48} />
                ) : (
                    <LuShieldAlert className="text-danger" size={48} />
                )}

                <h1 className="text-xl font-bold">
                    {isPending
                        ? "Waiting for Admin Approval"
                        : isRejected
                          ? "Access Request Rejected"
                          : isClosed
                            ? "Room Closed"
                            : "Access Unavailable"}
                </h1>

                {currentRoom && (
                    <div className="rounded-md bg-dark px-4 py-2 text-sm">
                        <p className="font-semibold">{currentRoom.name}</p>
                        <p className="font-mono text-xs text-primary">
                            {currentRoom.roomCode} • Admin:{" "}
                            {currentRoom.ownerUsername}
                        </p>
                    </div>
                )}

                <p className="text-sm text-slate-300">
                    {accessStatusMessage ||
                        (isPending
                            ? "Your request has been sent to the room administrator. You will enter automatically as soon as it is approved."
                            : "You do not currently have access to enter this room.")}
                </p>

                <div className="mt-2 flex gap-3">
                    {isPending && (
                        <button
                            type="button"
                            onClick={handleCancelRequest}
                            className="rounded-md border border-slate-500 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-dark"
                        >
                            Cancel Request
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={handleBackHome}
                        className="rounded-md bg-primary px-5 py-2 text-sm font-semibold text-black"
                    >
                        Back to Lobby
                    </button>
                </div>
            </div>
        </div>
    )
}

export default WaitingRoomPage
