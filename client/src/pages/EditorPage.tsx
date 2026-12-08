import backendApi from "@/api/backendApi"
import SplitterComponent from "@/components/SplitterComponent"
import ConnectionStatusPage from "@/components/connection/ConnectionStatusPage"
import WaitingRoomPage from "@/components/connection/WaitingRoomPage"
import Sidebar from "@/components/sidebar/Sidebar"
import WorkSpace from "@/components/workspace"
import { useAppContext } from "@/context/AppContext"
import { useAuth } from "@/context/AuthContext"
import { useSocket } from "@/context/SocketContext"
import useFullScreen from "@/hooks/useFullScreen"
import useUserActivity from "@/hooks/useUserActivity"
import { JoinRequestInfo, RoomRole, RoomSummary } from "@/types/room"
import { SocketEvent } from "@/types/socket"
import { USER_STATUS } from "@/types/user"
import { AxiosError } from "axios"
import { useEffect, useState } from "react"
import {
    useLocation,
    useNavigate,
    useParams,
    useSearchParams,
} from "react-router-dom"

function EditorPage() {
    useUserActivity()
    useFullScreen()

    const navigate = useNavigate()
    const location = useLocation()
    const { roomId } = useParams()
    const [searchParams] = useSearchParams()
    const { user: authUser, isLoading: authLoading } = useAuth()
    const {
        status,
        setStatus,
        setCurrentUser,
        setCurrentRoom,
        setCurrentRole,
        setPendingRequests,
        setAccessStatusMessage,
    } = useAppContext()
    const { socket } = useSocket()

    const [pendingRequestId, setPendingRequestId] = useState<string | null>(null)
    const inviteToken = searchParams.get("invite") || undefined

    // Redirect unauthenticated users to sign in, preserving intended room destination
    useEffect(() => {
        if (authLoading) return
        if (!authUser) {
            navigate("/", {
                replace: true,
                state: {
                    redirectTo: `${location.pathname}${location.search}`,
                    roomId,
                },
            })
        }
    }, [authLoading, authUser, location.pathname, location.search, navigate, roomId])

    // Verify room access and enter either workspace or waiting room
    useEffect(() => {
        if (authLoading || !authUser || !roomId) return
        let cancelled = false

        const verifyAndEnter = async () => {
            try {
                const res = await backendApi.get<{
                    room: RoomSummary
                    membershipStatus: "ACTIVE" | "REMOVED" | "REVOKED" | "NONE"
                    role: RoomRole | null
                    latestRequest: JoinRequestInfo | null
                }>(`/rooms/${encodeURIComponent(roomId)}`, {
                    params: inviteToken ? { invite: inviteToken } : undefined,
                })

                if (cancelled) return

                setCurrentRoom(res.data.room)
                setCurrentRole(res.data.role)

                if (res.data.membershipStatus === "ACTIVE") {
                    if (
                        res.data.room.status === "CLOSED" &&
                        res.data.role !== "ADMIN"
                    ) {
                        setAccessStatusMessage(
                            "This room is currently closed by the administrator.",
                        )
                        setStatus(USER_STATUS.ROOM_CLOSED)
                        return
                    }

                    setCurrentUser({
                        userId: authUser.id,
                        username: authUser.username,
                        roomId: res.data.room.id,
                        roomCode: res.data.room.roomCode,
                        role: res.data.role || undefined,
                    })

                    if (res.data.role === "ADMIN") {
                        backendApi
                            .get<{ joinRequests: JoinRequestInfo[] }>(
                                `/rooms/${encodeURIComponent(res.data.room.roomCode)}/dashboard`,
                            )
                            .then((dash) => {
                                if (!cancelled) {
                                    setPendingRequests(
                                        dash.data.joinRequests.filter(
                                            (r) => r.status === "PENDING",
                                        ),
                                    )
                                }
                            })
                            .catch(() => {})
                    }

                    const emitJoin = () => {
                        setStatus(USER_STATUS.ATTEMPTING_JOIN)
                        socket.emit(SocketEvent.JOIN_REQUEST, {
                            roomId: res.data.room.roomCode,
                            inviteToken,
                        })
                    }

                    if (socket.connected) {
                        emitJoin()
                    } else {
                        socket.once("connect", emitJoin)
                    }
                    return
                }

                if (res.data.membershipStatus === "REVOKED") {
                    setAccessStatusMessage(
                        "Your access to this room has been revoked by the administrator.",
                    )
                    setStatus(USER_STATUS.ACCESS_REVOKED)
                    return
                }

                if (res.data.latestRequest?.status === "PENDING") {
                    setPendingRequestId(res.data.latestRequest.id)
                    setAccessStatusMessage(
                        "Your access request is pending approval by the room administrator.",
                    )
                    setStatus(USER_STATUS.WAITING_APPROVAL)
                    return
                }

                if (res.data.latestRequest?.status === "REJECTED") {
                    setAccessStatusMessage(
                        "Your request to join this room was rejected by the administrator.",
                    )
                    setStatus(USER_STATUS.ACCESS_REJECTED)
                    return
                }

                // New visitor opening room link -> create pending access request automatically
                const reqRes = await backendApi.post<{
                    request: JoinRequestInfo
                    room: RoomSummary
                }>(`/rooms/${encodeURIComponent(res.data.room.roomCode)}/join-requests`, {
                    inviteToken,
                })

                if (cancelled) return
                setPendingRequestId(reqRes.data.request.id)
                setCurrentRoom(reqRes.data.room)
                setAccessStatusMessage(
                    "Your access request has been sent to the room administrator.",
                )
                setStatus(USER_STATUS.WAITING_APPROVAL)
            } catch (error) {
                if (cancelled) return
                const err = error as AxiosError<{ error?: string; code?: string }>
                const code = err.response?.data?.code
                const message =
                    err.response?.data?.error || "Unable to verify room access"
                setAccessStatusMessage(message)

                if (code === "ROOM_CLOSED") {
                    setStatus(USER_STATUS.ROOM_CLOSED)
                } else if (code === "ROOM_DELETED" || code === "ROOM_NOT_FOUND") {
                    setStatus(USER_STATUS.ROOM_DELETED)
                } else if (code === "ACCESS_REVOKED") {
                    setStatus(USER_STATUS.ACCESS_REVOKED)
                } else {
                    setStatus(USER_STATUS.CONNECTION_FAILED)
                }
            }
        }

        verifyAndEnter()
        return () => {
            cancelled = true
        }
    }, [
        authLoading,
        authUser,
        inviteToken,
        roomId,
        setAccessStatusMessage,
        setCurrentRole,
        setCurrentRoom,
        setCurrentUser,
        setPendingRequests,
        setStatus,
        socket,
    ])

    if (authLoading || !authUser) {
        return (
            <div className="flex h-screen items-center justify-center bg-dark text-slate-300">
                Authenticating session...
            </div>
        )
    }

    if (
        status === USER_STATUS.WAITING_APPROVAL ||
        status === USER_STATUS.ACCESS_REJECTED ||
        status === USER_STATUS.ACCESS_REVOKED ||
        status === USER_STATUS.ROOM_CLOSED ||
        status === USER_STATUS.ROOM_DELETED
    ) {
        return (
            <WaitingRoomPage
                roomCode={roomId || ""}
                pendingRequestId={pendingRequestId}
            />
        )
    }

    if (status === USER_STATUS.CONNECTION_FAILED) {
        return <ConnectionStatusPage />
    }

    if (status !== USER_STATUS.JOINED) {
        return (
            <div className="flex h-screen items-center justify-center bg-dark text-slate-300">
                Joining approved workspace...
            </div>
        )
    }

    return (
        <SplitterComponent>
            <Sidebar />
            <WorkSpace />
        </SplitterComponent>
    )
}

export default EditorPage
