import {
    ACTIVITY_STATE,
    AppContext as AppContextType,
    DrawingData,
} from "@/types/app"
import {
    JoinRequestInfo,
    NotificationInfo,
    RoomMemberInfo,
    RoomRole,
    RoomSummary,
} from "@/types/room"
import { RemoteUser, USER_STATUS, User } from "@/types/user"
import { ReactNode, createContext, useContext, useState } from "react"

const AppContext = createContext<AppContextType | null>(null)

export const useAppContext = (): AppContextType => {
    const context = useContext(AppContext)
    if (context === null) {
        throw new Error(
            "useAppContext must be used within a AppContextProvider",
        )
    }
    return context
}

function AppContextProvider({ children }: { children: ReactNode }) {
    const [users, setUsers] = useState<RemoteUser[]>([])
    const [status, setStatus] = useState<USER_STATUS>(USER_STATUS.INITIAL)
    const [currentUser, setCurrentUser] = useState<User>({
        username: "",
        roomId: "",
    })
    const [activityState, setActivityState] = useState<ACTIVITY_STATE>(
        ACTIVITY_STATE.CODING,
    )
    const [drawingData, setDrawingData] = useState<DrawingData>(null)
    const [currentRoom, setCurrentRoom] = useState<RoomSummary | null>(null)
    const [currentRole, setCurrentRole] = useState<RoomRole | null>(null)
    const [roomMembers, setRoomMembers] = useState<RoomMemberInfo[]>([])
    const [pendingRequests, setPendingRequests] = useState<JoinRequestInfo[]>(
        [],
    )
    const [notifications, setNotifications] = useState<NotificationInfo[]>([])
    const [accessStatusMessage, setAccessStatusMessage] = useState<string | null>(
        null,
    )

    return (
        <AppContext.Provider
            value={{
                users,
                setUsers,
                currentUser,
                setCurrentUser,
                status,
                setStatus,
                activityState,
                setActivityState,
                drawingData,
                setDrawingData,
                currentRoom,
                setCurrentRoom,
                currentRole,
                setCurrentRole,
                roomMembers,
                setRoomMembers,
                pendingRequests,
                setPendingRequests,
                notifications,
                setNotifications,
                accessStatusMessage,
                setAccessStatusMessage,
            }}
        >
            {children}
        </AppContext.Provider>
    )
}

export { AppContextProvider }
export default AppContext
