import { DrawingData } from "@/types/app"
import {
    SocketContext as SocketContextType,
    SocketEvent,
    SocketId,
} from "@/types/socket"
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
import { Socket, io } from "socket.io-client"
import { useAppContext } from "./AppContext"

const SocketContext = createContext<SocketContextType | null>(null)

export const useSocket = (): SocketContextType => {
    const context = useContext(SocketContext)
    if (!context) {
        throw new Error("useSocket must be used within a SocketProvider")
    }
    return context
}

const SOCKET_URL =
    import.meta.env.VITE_SOCKET_URL ||
    import.meta.env.VITE_BACKEND_URL ||
    `${window.location.protocol}//${window.location.hostname}:3000`
const SOCKET_PATH = import.meta.env.VITE_SOCKET_PATH || "/socket.io"

const SocketProvider = ({ children }: { children: ReactNode }) => {
    const {
        setUsers,
        status,
        setStatus,
        currentUser,
        setCurrentUser,
        drawingData,
        setDrawingData,
    } = useAppContext()

    const connectionErrorShown = useRef(false)
    const drawingDataRef = useRef<DrawingData>(drawingData)
    const currentUserRef = useRef<User>(currentUser)
    const statusRef = useRef<USER_STATUS>(status)

    useEffect(() => {
        drawingDataRef.current = drawingData
    }, [drawingData])

    useEffect(() => {
        currentUserRef.current = currentUser
    }, [currentUser])

    useEffect(() => {
        statusRef.current = status
    }, [status])

    const socket: Socket = useMemo(
        () =>
            io(SOCKET_URL, {
                path: SOCKET_PATH,
                reconnectionAttempts: 5,
            }),
        [],
    )

    const handleError = useCallback(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (err: any) => {
            console.error("Socket connection failed", err?.message || err)
            if (statusRef.current === USER_STATUS.ATTEMPTING_JOIN || statusRef.current === USER_STATUS.JOINED) {
                setStatus(USER_STATUS.CONNECTION_FAILED)
            }
            if (connectionErrorShown.current) return
            connectionErrorShown.current = true
            toast.dismiss()
            toast.error("Failed to connect to the server")
        },
        [setStatus],
    )

    const handleUsernameExist = useCallback(() => {
        toast.dismiss()
        setStatus(USER_STATUS.INITIAL)
        toast.error(
            "The username you chose already exists in the room. Please choose a different username.",
        )
    }, [setStatus])

    const handleJoiningAccept = useCallback(
        ({ user, users }: { user: User; users: RemoteUser[] }) => {
            setCurrentUser(user)
            setUsers(users)
            toast.dismiss()
            setStatus(USER_STATUS.JOINED)

            if (users.length > 1) {
                toast.loading("Syncing data, please wait...")
            }
        },
        [setCurrentUser, setStatus, setUsers],
    )

    const handleUserLeft = useCallback(
        ({ user }: { user: RemoteUser | User }) => {
            toast.success(`${user.username} left the room`)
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

    const handleRequestDrawing = useCallback(
        ({ socketId }: { socketId: SocketId }) => {
            socket.emit(SocketEvent.SYNC_DRAWING, {
                socketId,
                drawingData: drawingDataRef.current,
            })
        },
        [socket],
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
        }

        const handleReconnect = () => {
            connectionErrorShown.current = false
            const user = currentUserRef.current
            if (
                user.roomId &&
                user.username &&
                statusRef.current !== USER_STATUS.DISCONNECTED
            ) {
                socket.emit(SocketEvent.JOIN_REQUEST, {
                    roomId: user.roomId,
                    username: user.username,
                })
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
        socket.on(SocketEvent.USERNAME_EXISTS, handleUsernameExist)
        socket.on(SocketEvent.JOIN_ACCEPTED, handleJoiningAccept)
        socket.on(SocketEvent.USER_DISCONNECTED, handleUserLeft)
        socket.on(SocketEvent.REQUEST_DRAWING, handleRequestDrawing)
        socket.on(SocketEvent.SYNC_DRAWING, handleDrawingSync)

        return () => {
            socket.off("connect", handleConnect)
            socket.off("connect_error", handleError)
            socket.off("connect_failed", handleError)
            socket.io.off("reconnect", handleReconnect)
            socket.io.off("reconnect_failed", handleReconnectFailed)
            socket.off(SocketEvent.USERNAME_EXISTS, handleUsernameExist)
            socket.off(SocketEvent.JOIN_ACCEPTED, handleJoiningAccept)
            socket.off(SocketEvent.USER_DISCONNECTED, handleUserLeft)
            socket.off(SocketEvent.REQUEST_DRAWING, handleRequestDrawing)
            socket.off(SocketEvent.SYNC_DRAWING, handleDrawingSync)
        }
    }, [
        handleDrawingSync,
        handleError,
        handleJoiningAccept,
        handleRequestDrawing,
        handleUserLeft,
        handleUsernameExist,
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
