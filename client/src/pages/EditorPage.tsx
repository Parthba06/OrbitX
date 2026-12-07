import SplitterComponent from "@/components/SplitterComponent"
import ConnectionStatusPage from "@/components/connection/ConnectionStatusPage"
import Sidebar from "@/components/sidebar/Sidebar"
import WorkSpace from "@/components/workspace"
import { useAppContext } from "@/context/AppContext"
import { useSocket } from "@/context/SocketContext"
import useFullScreen from "@/hooks/useFullScreen"
import useUserActivity from "@/hooks/useUserActivity"
import { SocketEvent } from "@/types/socket"
import { USER_STATUS, User } from "@/types/user"
import { useEffect } from "react"
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"

function EditorPage() {
    // Listen user online/offline status
    useUserActivity()
    // Enable fullscreen mode
    useFullScreen()
    const navigate = useNavigate()
    const { roomId } = useParams()
    const { status, setStatus, setCurrentUser, currentUser } = useAppContext()
    const { socket } = useSocket()
    const location = useLocation()
    const [searchParams] = useSearchParams()

    useEffect(() => {
        if (currentUser.username.length > 0) return

        const username = location.state?.username || searchParams.get("username")
        if (!username || username.trim() === "") {
            navigate("/", {
                state: { roomId },
            })
            return
        }

        if (roomId) {
            const user: User = {
                username: username.trim(),
                roomId: roomId.trim(),
            }
            setCurrentUser(user)

            const emitJoin = () => {
                setStatus(USER_STATUS.ATTEMPTING_JOIN)
                socket.emit(SocketEvent.JOIN_REQUEST, user)
            }

            if (socket.connected) {
                emitJoin()
            } else {
                socket.once("connect", emitJoin)
            }

            const handleUsernameExistsOnDirectJoin = () => {
                setCurrentUser({ username: "", roomId: roomId.trim() })
                navigate("/", {
                    state: { roomId: roomId.trim() },
                })
            }
            socket.on(SocketEvent.USERNAME_EXISTS, handleUsernameExistsOnDirectJoin)

            return () => {
                socket.off("connect", emitJoin)
                socket.off(
                    SocketEvent.USERNAME_EXISTS,
                    handleUsernameExistsOnDirectJoin,
                )
            }
        }
    }, [
        currentUser.username,
        location.state?.username,
        searchParams,
        navigate,
        roomId,
        setCurrentUser,
        setStatus,
        socket,
    ])

    if (status === USER_STATUS.CONNECTION_FAILED) {
        return <ConnectionStatusPage />
    }

    return (
        <SplitterComponent>
            <Sidebar />
            <WorkSpace />
        </SplitterComponent>
    )
}

export default EditorPage
