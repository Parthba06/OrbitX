import { StoreSnapshot, TLRecord } from "@tldraw/tldraw"
import {
    JoinRequestInfo,
    NotificationInfo,
    RoomMemberInfo,
    RoomRole,
    RoomSummary,
} from "./room"
import { RemoteUser, User, USER_STATUS } from "./user"

type DrawingData = StoreSnapshot<TLRecord> | null

enum ACTIVITY_STATE {
    CODING = "coding",
    DRAWING = "drawing",
}

interface AppContext {
    users: RemoteUser[]
    setUsers: (
        users: RemoteUser[] | ((users: RemoteUser[]) => RemoteUser[]),
    ) => void
    currentUser: User
    setCurrentUser: (user: User) => void
    status: USER_STATUS
    setStatus: (status: USER_STATUS) => void
    activityState: ACTIVITY_STATE
    setActivityState: (state: ACTIVITY_STATE) => void
    drawingData: DrawingData
    setDrawingData: (data: DrawingData) => void
    currentRoom: RoomSummary | null
    setCurrentRoom: (room: RoomSummary | null) => void
    currentRole: RoomRole | null
    setCurrentRole: (role: RoomRole | null) => void
    roomMembers: RoomMemberInfo[]
    setRoomMembers: (
        members:
            | RoomMemberInfo[]
            | ((prev: RoomMemberInfo[]) => RoomMemberInfo[]),
    ) => void
    pendingRequests: JoinRequestInfo[]
    setPendingRequests: (
        requests:
            | JoinRequestInfo[]
            | ((prev: JoinRequestInfo[]) => JoinRequestInfo[]),
    ) => void
    notifications: NotificationInfo[]
    setNotifications: (
        notifications:
            | NotificationInfo[]
            | ((prev: NotificationInfo[]) => NotificationInfo[]),
    ) => void
    accessStatusMessage: string | null
    setAccessStatusMessage: (msg: string | null) => void
}

export { ACTIVITY_STATE }
export type { AppContext, DrawingData }
