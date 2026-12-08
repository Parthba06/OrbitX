import { getSocketPath, getSocketUrl } from "@/config/env"
import { DrawingData } from "@/types/app"
import {
    JoinRequestInfo,
    NotificationInfo,
    RoomMemberInfo,
    RoomRole,
    RoomSummary,
} from "@/types/room"
import { SocketEvent } from "@/types/socket"
import { RemoteUser, USER_STATUS, User } from "@/types/user"
import {
    ReactNode,
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
} from "react"
import { toast } from "react-hot-toast"
import { io, Socket } from "socket.io-client"
import { useAppContext } from "./AppContext"
import { useAuth } from "./AuthContext"

interface SocketContextValue {
    socket: Socket
}

const SocketContext = createContext<SocketContextValue | null>(null)

export const useSocket = () => {
    const context = useContext(SocketContext)
    if (!context) {
        throw new Error("useSocket must be used within a SocketProvider")
    }
    return context
}

const SOCKET_URL = getSocketUrl()
const SOCKET_PATH = getSocketPath()

const SocketProvider = ({ children }: { children: ReactNode }) => {
    const { user: authUser, accessToken } = useAuth()
    const {
        setUsers,
        status,
        setStatus,
        currentUser,
        setCurrentUser,
        drawingData,
        setDrawingData,
        currentRoom,
        setCurrentRoom,
        setCurrentRole,
        setRoomMembers,
        setPendingRequests,
        setNotifications,
        setAccessStatusMessage,
    } = useAppContext()

    const connectionErrorShown = useRef(false)
    const drawingDataRef = useRef<DrawingData>(drawingData)
    const currentUserRef = useRef<User>(currentUser)
    const statusRef = useRef<USER_STATUS>(status)
    const currentRoomRef = useRef<RoomSummary | null>(currentRoom)
    const authUserRef = useRef(authUser)

    useEffect(() => {
        drawingDataRef.current = drawingData
    }, [drawingData])

    useEffect(() => {
        currentUserRef.current = currentUser
    }, [currentUser])

    useEffect(() => {
        statusRef.current = status
    }, [status])

    useEffect(() => {
        currentRoomRef.current = currentRoom
    }, [currentRoom])

    useEffect(() => {
        authUserRef.current = authUser
    }, [authUser])

    const socket: Socket = useMemo(
        () =>
            io(SOCKET_URL, {
                path: SOCKET_PATH,
                autoConnect: false,
                withCredentials: true,
                transports: ["websocket", "polling"],
                reconnection: true,
                reconnectionAttempts: 10,
                reconnectionDelay: 1000,
                reconnectionDelayMax: 5000,
                timeout: 20000,
            }),
        [],
    )

    // Connect / reconnect socket whenever authenticated accessToken changes
    useEffect(() => {
        if (!accessToken || !authUser) {
            if (socket.connected) {
                socket.disconnect()
            }
            return
        }

        socket.auth = { token: accessToken }
        if (!socket.connected) {
            socket.connect()
        } else {
            socket.disconnect()
            socket.connect()
        }
    }, [accessToken, authUser, socket])

    const handleError = useCallback(
        (err: Error & { message?: string }) => {
            console.error("Socket connection failed", err?.message || err)
            if (err?.message === "UNAUTHORIZED") {
                return
            }
            if (
                statusRef.current === USER_STATUS.ATTEMPTING_JOIN ||
                statusRef.current === USER_STATUS.JOINED
            ) {
                setStatus(USER_STATUS.CONNECTION_FAILED)
            }
            if (connectionErrorShown.current) return
            connectionErrorShown.current = true
            toast.dismiss()
            toast.error("Failed to connect to the server")
        },
        [setStatus],
    )

    const handleJoiningAccept = useCallback(
        ({
            user,
            users,
            room,
            role,
            members,
        }: {
            user: User
            users: RemoteUser[]
            room?: RoomSummary
            role?: RoomRole
            members?: RoomMemberInfo[]
        }) => {
            setCurrentUser(user)
            setUsers(users)
            if (room) setCurrentRoom(room)
            if (role) setCurrentRole(role)
            if (members) setRoomMembers(members)
            setAccessStatusMessage(null)
            toast.dismiss()
        },
        [
            setAccessStatusMessage,
            setCurrentRole,
            setCurrentRoom,
            setCurrentUser,
            setRoomMembers,
            setStatus,
            setUsers,
        ],
    )

    const handleRoomStateSync = useCallback(
        ({
            room,
            role,
            drawingData: syncedDrawing,
            members,
            users,
        }: {
            room: RoomSummary
            role: RoomRole
            drawingData: DrawingData
            members: RoomMemberInfo[]
            users: RemoteUser[]
        }) => {
            setCurrentRoom(room)
            setCurrentRole(role)
            setRoomMembers(members)
            setUsers(users)
            if (syncedDrawing) {
                setDrawingData(syncedDrawing)
            }
            setStatus(USER_STATUS.JOINED)
        },
        [
            setCurrentRole,
            setCurrentRoom,
            setDrawingData,
            setRoomMembers,
            setStatus,
            setUsers,
        ],
    )

    const handleJoinPending = useCallback(
        ({ room }: { room?: RoomSummary }) => {
            if (room) setCurrentRoom(room)
            setAccessStatusMessage(
                "Your access request is pending approval by the room administrator.",
            )
            setStatus(USER_STATUS.WAITING_APPROVAL)
            toast.dismiss()
        },
        [setAccessStatusMessage, setCurrentRoom, setStatus],
    )

    const handleJoinRequestCreated = useCallback(
        ({ request }: { request: JoinRequestInfo }) => {
            setPendingRequests((prev) =>
                prev.some((r) => r.id === request.id) ? prev : [request, ...prev],
            )
            toast(`${request.username} requested access to ${request.roomCode}`, {
                icon: "🔔",
            })
        },
        [setPendingRequests],
    )

    const handleJoinRequestApproved = useCallback(
        ({ request }: { request: JoinRequestInfo }) => {
            toast.dismiss()
            toast.success(`Access approved for room ${request.roomCode}!`)
            setAccessStatusMessage(null)
            if (
                statusRef.current === USER_STATUS.WAITING_APPROVAL ||
                currentRoomRef.current?.roomCode === request.roomCode
            ) {
                socket.emit(SocketEvent.JOIN_REQUEST, {
                    roomId: request.roomCode,
                })
            }
        },
        [setAccessStatusMessage, socket],
    )

    const handleJoinRequestRejected = useCallback(
        ({ request }: { request: JoinRequestInfo }) => {
            toast.dismiss()
            toast.error(`Access rejected for room ${request.roomCode}`)
            setAccessStatusMessage(
                "Your request to join this room was rejected by the administrator.",
            )
            if (
                statusRef.current === USER_STATUS.WAITING_APPROVAL ||
                currentRoomRef.current?.roomCode === request.roomCode
            ) {
                setStatus(USER_STATUS.ACCESS_REJECTED)
            }
        },
        [setAccessStatusMessage, setStatus],
    )

    const handleMemberJoined = useCallback(
        ({
            user,
            member,
        }: {
            user?: RemoteUser
            member?: RoomMemberInfo
        }) => {
            if (user && user.userId !== authUserRef.current?.id) {
                toast.success(`${user.username} entered the room`)
            }
            if (member) {
                setRoomMembers((prev) => {
                    const filtered = prev.filter((m) => m.userId !== member.userId)
                    return [...filtered, member]
                })
                setPendingRequests((prev) =>
                    prev.filter((r) => r.userId !== member.userId),
                )
            }
        },
        [setPendingRequests, setRoomMembers],
    )

    const handleMemberLeft = useCallback(
        ({ user }: { user: RemoteUser | User }) => {
            setUsers((prevUsers) =>
                prevUsers.filter((u) => {
                    if ("socketId" in user && user.socketId) {
                        return u.socketId !== user.socketId
                    }
                    return u.username !== user.username
                }),
            )
        },
        [setUsers],
    )

    const handleMemberRemoved = useCallback(
        ({
            userId,
            status: memberStatus,
        }: {
            roomCode?: string
            userId?: string
            status?: string
        }) => {
            if (!userId || userId === authUserRef.current?.id) {
                setStatus(USER_STATUS.ACCESS_REVOKED)
                setAccessStatusMessage(
                    memberStatus === "REVOKED"
                        ? "Your access to this room has been revoked by the administrator."
                        : "You have been removed from this room.",
                )
                setUsers([])
                setDrawingData(null)
                toast.error(
                    memberStatus === "REVOKED"
                        ? "Your room access was revoked"
                        : "You were removed from the room",
                )
                return
            }

            setRoomMembers((prev) => prev.filter((m) => m.userId !== userId))
            setUsers((prev) => prev.filter((u) => u.userId !== userId))
        },
        [setAccessStatusMessage, setDrawingData, setRoomMembers, setStatus, setUsers],
    )

    const handleMemberRoleUpdated = useCallback(
        ({ member }: { member: RoomMemberInfo }) => {
            setRoomMembers((prev) =>
                prev.map((m) => (m.userId === member.userId ? member : m)),
            )
            if (member.userId === authUserRef.current?.id) {
                setCurrentRole(member.role)
                setCurrentUser({ ...currentUserRef.current, role: member.role })
                toast.success(`Your role was updated to ${member.role}`)
            }
        },
        [setCurrentRole, setCurrentUser, setRoomMembers],
    )

    const handleRoomUpdated = useCallback(
        ({ room }: { room: RoomSummary }) => {
            setCurrentRoom(room)
        },
        [setCurrentRoom],
    )

    const handleRoomClosed = useCallback(
        ({ room }: { room: RoomSummary }) => {
            setCurrentRoom(room)
            if (room.ownerId !== authUserRef.current?.id) {
                setStatus(USER_STATUS.ROOM_CLOSED)
                setAccessStatusMessage("This room has been closed by the administrator.")
                toast.error("Room was closed by the administrator")
            }
        },
        [setAccessStatusMessage, setCurrentRoom, setStatus],
    )

    const handleRoomReopened = useCallback(
        ({ room }: { room: RoomSummary }) => {
            setCurrentRoom(room)
            toast.success("Room has been reopened")
        },
        [setCurrentRoom],
    )

    const handleRoomDeleted = useCallback(() => {
        setStatus(USER_STATUS.ROOM_DELETED)
        setAccessStatusMessage("This room has been permanently deleted.")
        setUsers([])
        setDrawingData(null)
        toast.error("Room has been deleted by the administrator")
    }, [setAccessStatusMessage, setDrawingData, setStatus, setUsers])

    const handleAuthorizationError = useCallback(
        ({ code, error }: { code: string; error: string }) => {
            toast.dismiss()
            if (code === "ROOM_CLOSED") {
                setStatus(USER_STATUS.ROOM_CLOSED)
                setAccessStatusMessage(error)
            } else if (code === "ROOM_DELETED" || code === "ROOM_NOT_FOUND") {
                setStatus(USER_STATUS.ROOM_DELETED)
                setAccessStatusMessage(error)
            } else if (code === "ACCESS_REVOKED" || code === "ACCESS_REMOVED") {
                setStatus(USER_STATUS.ACCESS_REVOKED)
                setAccessStatusMessage(error)
            }
            toast.error(error)
        },
        [setAccessStatusMessage, setStatus],
    )

    const handleNotification = useCallback(
        (notification: NotificationInfo) => {
            setNotifications((prev) => [notification, ...prev].slice(0, 50))
        },
        [setNotifications],
    )

    const handleDrawingSync = useCallback(
        ({ drawingData: remoteDrawingData }: { drawingData: DrawingData }) => {
            setDrawingData(remoteDrawingData)
        },
        [setDrawingData],
    )

    useEffect(() => {
        const handleConnect = () => {
            connectionErrorShown.current = false
            if (statusRef.current === USER_STATUS.CONNECTION_FAILED) {
                setStatus(USER_STATUS.INITIAL)
            }
            const roomCode =
                currentRoomRef.current?.roomCode || currentUserRef.current.roomId
            if (roomCode && statusRef.current === USER_STATUS.JOINED) {
                socket.emit(SocketEvent.JOIN_REQUEST, { roomId: roomCode })
            }
        }

        const handleReconnect = () => {
            connectionErrorShown.current = false
            const roomCode =
                currentRoomRef.current?.roomCode || currentUserRef.current.roomId
            if (
                roomCode &&
                statusRef.current === USER_STATUS.JOINED
            ) {
                socket.emit(SocketEvent.JOIN_REQUEST, { roomId: roomCode })
            }
        }

        const handleReconnectFailed = () => {
            setStatus(USER_STATUS.CONNECTION_FAILED)
            toast.dismiss()
            toast.error("Unable to reconnect to the server")
        }

        socket.on("connect", handleConnect)
        socket.on("connect_error", handleError)
        socket.on("connect_failed", handleError)
        socket.io.on("reconnect", handleReconnect)
        socket.io.on("reconnect_failed", handleReconnectFailed)

        socket.on(SocketEvent.JOIN_ACCEPTED, handleJoiningAccept)
        socket.on(SocketEvent.ROOM_STATE_SYNC, handleRoomStateSync)
        socket.on(SocketEvent.JOIN_PENDING, handleJoinPending)
        socket.on(SocketEvent.JOIN_REQUEST_CREATED, handleJoinRequestCreated)
        socket.on(SocketEvent.JOIN_REQUEST_APPROVED, handleJoinRequestApproved)
        socket.on(SocketEvent.JOIN_REQUEST_REJECTED, handleJoinRequestRejected)
        socket.on(SocketEvent.MEMBER_JOINED, handleMemberJoined)
        socket.on(SocketEvent.MEMBER_LEFT, handleMemberLeft)
        socket.on(SocketEvent.USER_DISCONNECTED, handleMemberLeft)
        socket.on(SocketEvent.MEMBER_REMOVED, handleMemberRemoved)
        socket.on(SocketEvent.MEMBER_ROLE_UPDATED, handleMemberRoleUpdated)
        socket.on(SocketEvent.ROOM_UPDATED, handleRoomUpdated)
        socket.on(SocketEvent.ROOM_CLOSED, handleRoomClosed)
        socket.on(SocketEvent.ROOM_REOPENED, handleRoomReopened)
        socket.on(SocketEvent.ROOM_DELETED, handleRoomDeleted)
        socket.on(SocketEvent.AUTHORIZATION_ERROR, handleAuthorizationError)
        socket.on(SocketEvent.NOTIFICATION, handleNotification)
        socket.on(SocketEvent.SYNC_DRAWING, handleDrawingSync)

        return () => {
            socket.off("connect", handleConnect)
            socket.off("connect_error", handleError)
            socket.off("connect_failed", handleError)
            socket.io.off("reconnect", handleReconnect)
            socket.io.off("reconnect_failed", handleReconnectFailed)

            socket.off(SocketEvent.JOIN_ACCEPTED, handleJoiningAccept)
            socket.off(SocketEvent.ROOM_STATE_SYNC, handleRoomStateSync)
            socket.off(SocketEvent.JOIN_PENDING, handleJoinPending)
            socket.off(SocketEvent.JOIN_REQUEST_CREATED, handleJoinRequestCreated)
            socket.off(SocketEvent.JOIN_REQUEST_APPROVED, handleJoinRequestApproved)
            socket.off(SocketEvent.JOIN_REQUEST_REJECTED, handleJoinRequestRejected)
            socket.off(SocketEvent.MEMBER_JOINED, handleMemberJoined)
            socket.off(SocketEvent.MEMBER_LEFT, handleMemberLeft)
            socket.off(SocketEvent.USER_DISCONNECTED, handleMemberLeft)
            socket.off(SocketEvent.MEMBER_REMOVED, handleMemberRemoved)
            socket.off(SocketEvent.MEMBER_ROLE_UPDATED, handleMemberRoleUpdated)
            socket.off(SocketEvent.ROOM_UPDATED, handleRoomUpdated)
            socket.off(SocketEvent.ROOM_CLOSED, handleRoomClosed)
            socket.off(SocketEvent.ROOM_REOPENED, handleRoomReopened)
            socket.off(SocketEvent.ROOM_DELETED, handleRoomDeleted)
            socket.off(SocketEvent.AUTHORIZATION_ERROR, handleAuthorizationError)
            socket.off(SocketEvent.NOTIFICATION, handleNotification)
            socket.off(SocketEvent.SYNC_DRAWING, handleDrawingSync)
        }
    }, [
        handleAuthorizationError,
        handleDrawingSync,
        handleError,
        handleJoinPending,
        handleJoinRequestApproved,
        handleJoinRequestCreated,
        handleJoinRequestRejected,
        handleJoiningAccept,
        handleMemberJoined,
        handleMemberLeft,
        handleMemberRemoved,
        handleMemberRoleUpdated,
        handleNotification,
        handleRoomClosed,
        handleRoomDeleted,
        handleRoomReopened,
        handleRoomStateSync,
        handleRoomUpdated,
        setStatus,
        socket,
    ])

    return (
        <SocketContext.Provider
            value={{
                socket,
            }}
        >
            {children}
        </SocketContext.Provider>
    )
}

export { SocketProvider }
export default SocketContext
