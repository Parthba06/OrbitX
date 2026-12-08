import backendApi from "@/api/backendApi"
import logo from "@/assets/logo.svg"
import { useAppContext } from "@/context/AppContext"
import { useAuth } from "@/context/AuthContext"
import { useSocket } from "@/context/SocketContext"
import { JoinRequestInfo, RoomSummary } from "@/types/room"
import { SocketEvent } from "@/types/socket"
import { USER_STATUS } from "@/types/user"
import { AxiosError } from "axios"
import { FormEvent, useCallback, useEffect, useState } from "react"
import { toast } from "react-hot-toast"
import { LuCheck, LuCopy, LuLogOut, LuPlus, LuShieldCheck } from "react-icons/lu"
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"

type AuthMode = "login" | "register" | "forgot"

const FormComponent = () => {
    const location = useLocation()
    const navigate = useNavigate()
    const { roomCode: routeRoomCode } = useParams()
    const [searchParams] = useSearchParams()
    const { user, isLoading: authLoading, login, register, logout } = useAuth()
    const { socket } = useSocket()
    const { setStatus, setCurrentRoom, setAccessStatusMessage } = useAppContext()

    // Auth state
    const [authMode, setAuthMode] = useState<AuthMode>("login")
    const [identifier, setIdentifier] = useState("")
    const [username, setUsername] = useState("")
    const [email, setEmail] = useState("")
    const [password, setPassword] = useState("")
    const [submittingAuth, setSubmittingAuth] = useState(false)

    // Lobby state
    const [activeTab, setActiveTab] = useState<"join" | "create">("create")
    const [roomName, setRoomName] = useState("")
    const [roomCodeInput, setRoomCodeInput] = useState("")
    const [createdRoom, setCreatedRoom] = useState<{
        room: RoomSummary
        invitationLink: string
    } | null>(null)
    const [myRooms, setMyRooms] = useState<RoomSummary[]>([])
    const [myPendingRequests, setMyPendingRequests] = useState<JoinRequestInfo[]>([])
    const [submittingRoom, setSubmittingRoom] = useState(false)

    const inviteToken = searchParams.get("invite") || undefined
    const redirectTarget = (location.state as { redirectTo?: string } | null)?.redirectTo
    const prefilledRoom =
        routeRoomCode ||
        (location.state as { roomId?: string } | null)?.roomId ||
        ""

    useEffect(() => {
        if (prefilledRoom) {
            setRoomCodeInput(prefilledRoom)
            setActiveTab("join")
        }
    }, [prefilledRoom])

    const loadMyRooms = useCallback(async () => {
        if (!user) return
        try {
            const res = await backendApi.get<{
                memberRooms: RoomSummary[]
                pendingRequests: JoinRequestInfo[]
            }>("/rooms")
            setMyRooms(res.data.memberRooms || [])
            setMyPendingRequests(res.data.pendingRequests || [])
        } catch {
            // Silent refresh failure
        }
    }, [user])

    useEffect(() => {
        loadMyRooms()
    }, [loadMyRooms])

    useEffect(() => {
        if (!user) return
        const refreshOnEvent = () => {
            loadMyRooms()
        }
        socket.on(SocketEvent.JOIN_REQUEST_APPROVED, refreshOnEvent)
        socket.on(SocketEvent.JOIN_REQUEST_REJECTED, refreshOnEvent)
        socket.on(SocketEvent.ROOM_DELETED, refreshOnEvent)
        return () => {
            socket.off(SocketEvent.JOIN_REQUEST_APPROVED, refreshOnEvent)
            socket.off(SocketEvent.JOIN_REQUEST_REJECTED, refreshOnEvent)
            socket.off(SocketEvent.ROOM_DELETED, refreshOnEvent)
        }
    }, [loadMyRooms, socket, user])

    const extractErrorMessage = (err: unknown, fallback: string) => {
        if (err instanceof AxiosError) {
            const msg = (err.response?.data as { error?: string } | undefined)?.error
            if (msg) return msg
        }
        return fallback
    }

    const handleAuthSubmit = async (e: FormEvent) => {
        e.preventDefault()
        if (submittingAuth) return
        setSubmittingAuth(true)
        try {
            if (authMode === "login") {
                await login(identifier.trim(), password)
                toast.success("Signed in successfully")
            } else if (authMode === "register") {
                await register(username.trim(), email.trim(), password)
                toast.success("Account created successfully")
            } else {
                const res = await backendApi.post<{ message: string }>(
                    "/auth/forgot-password",
                    { email: email.trim() },
                )
                toast.success(res.data.message)
                setAuthMode("login")
            }
            if (redirectTarget) {
                navigate(redirectTarget, { replace: true })
            }
        } catch (err) {
            toast.error(extractErrorMessage(err, "Authentication failed"))
        } finally {
            setSubmittingAuth(false)
        }
    }

    const handleCreateRoom = async (e: FormEvent) => {
        e.preventDefault()
        if (submittingRoom) return
        if (roomName.trim().length < 3) {
            toast.error("Room name must be at least 3 characters")
            return
        }
        setSubmittingRoom(true)
        try {
            const res = await backendApi.post<{
                room: RoomSummary
                invitationToken: string
            }>("/rooms", { name: roomName.trim() })

            const invitationLink = `${window.location.origin}/editor/${res.data.room.roomCode}?invite=${encodeURIComponent(res.data.invitationToken)}`
            setCreatedRoom({ room: res.data.room, invitationLink })
            setRoomName("")
            toast.success(`Room ${res.data.room.roomCode} created`)
            await loadMyRooms()
        } catch (err) {
            toast.error(extractErrorMessage(err, "Failed to create room"))
        } finally {
            setSubmittingRoom(false)
        }
    }

    const handleRequestJoin = async (e: FormEvent) => {
        e.preventDefault()
        if (submittingRoom) return
        const code = roomCodeInput.trim().toUpperCase()
        if (!code) {
            toast.error("Enter a valid Room ID")
            return
        }
        setSubmittingRoom(true)
        try {
            const statusRes = await backendApi.get<{
                room: RoomSummary
                membershipStatus: string
            }>(`/rooms/${encodeURIComponent(code)}`, {
                params: inviteToken ? { invite: inviteToken } : undefined,
            })

            if (statusRes.data.membershipStatus === "ACTIVE") {
                navigate(
                    `/editor/${code}${inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : ""}`,
                )
                return
            }

            const reqRes = await backendApi.post<{
                room: RoomSummary
                request: JoinRequestInfo
            }>(`/rooms/${encodeURIComponent(code)}/join-requests`, {
                inviteToken,
            })

            setCurrentRoom(reqRes.data.room)
            setAccessStatusMessage(
                "Your access request is pending approval by the room administrator.",
            )
            setStatus(USER_STATUS.WAITING_APPROVAL)
            toast.success("Access request submitted to room admin")
            navigate(`/editor/${code}`)
        } catch (err) {
            const message = extractErrorMessage(err, "Unable to request room access")
            if (
                err instanceof AxiosError &&
                (err.response?.data as { code?: string } | undefined)?.code ===
                    "DUPLICATE_PENDING_REQUEST"
            ) {
                setStatus(USER_STATUS.WAITING_APPROVAL)
                navigate(`/editor/${code}`)
                return
            }
            toast.error(message)
        } finally {
            setSubmittingRoom(false)
        }
    }

    const copyText = async (value: string, label: string) => {
        try {
            await navigator.clipboard.writeText(value)
            toast.success(`${label} copied`)
        } catch {
            toast.error("Clipboard copy failed")
        }
    }

    if (authLoading) {
        return (
            <div className="flex w-full max-w-[500px] flex-col items-center justify-center gap-4 p-8 text-slate-300">
                <img src={logo} alt="Logo" className="w-64" />
                <p>Verifying session...</p>
            </div>
        )
    }

    if (!user) {
        return (
            <div className="flex w-full max-w-[460px] flex-col gap-4 rounded-xl border border-darkHover bg-dark/80 p-6 shadow-xl">
                <img src={logo} alt="OrbitX" className="mx-auto w-56" />
                <div className="flex rounded-lg bg-darkHover p-1 text-sm font-medium">
                    <button
                        type="button"
                        onClick={() => setAuthMode("login")}
                        className={`flex-1 rounded-md py-2 ${
                            authMode === "login"
                                ? "bg-primary text-black"
                                : "text-slate-300"
                        }`}
                    >
                        Sign In
                    </button>
                    <button
                        type="button"
                        onClick={() => setAuthMode("register")}
                        className={`flex-1 rounded-md py-2 ${
                            authMode === "register"
                                ? "bg-primary text-black"
                                : "text-slate-300"
                        }`}
                    >
                        Create Account
                    </button>
                </div>

                <form onSubmit={handleAuthSubmit} className="flex flex-col gap-3">
                    {authMode === "login" && (
                        <input
                            type="text"
                            placeholder="Username or Email"
                            value={identifier}
                            onChange={(e) => setIdentifier(e.target.value)}
                            className="w-full rounded-md border border-gray-600 bg-darkHover px-3 py-2.5 text-white focus:border-primary focus:outline-none"
                            required
                        />
                    )}
                    {authMode === "register" && (
                        <>
                            <input
                                type="text"
                                placeholder="Username (3-32 chars, letters/numbers/_/-)"
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                className="w-full rounded-md border border-gray-600 bg-darkHover px-3 py-2.5 text-white focus:border-primary focus:outline-none"
                                required
                            />
                            <input
                                type="email"
                                placeholder="Email address"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                className="w-full rounded-md border border-gray-600 bg-darkHover px-3 py-2.5 text-white focus:border-primary focus:outline-none"
                                required
                            />
                        </>
                    )}
                    {authMode === "forgot" && (
                        <input
                            type="email"
                            placeholder="Enter your account email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="w-full rounded-md border border-gray-600 bg-darkHover px-3 py-2.5 text-white focus:border-primary focus:outline-none"
                            required
                        />
                    )}
                    {authMode !== "forgot" && (
                        <input
                            type="password"
                            placeholder={
                                authMode === "register"
                                    ? "Password (min 8 chars, letter + number)"
                                    : "Password"
                            }
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full rounded-md border border-gray-600 bg-darkHover px-3 py-2.5 text-white focus:border-primary focus:outline-none"
                            required
                        />
                    )}

                    <button
                        type="submit"
                        disabled={submittingAuth}
                        className="mt-1 w-full rounded-md bg-primary py-2.5 text-base font-semibold text-black disabled:opacity-60"
                    >
                        {submittingAuth
                            ? "Please wait..."
                            : authMode === "login"
                              ? "Sign In"
                              : authMode === "register"
                                ? "Register & Continue"
                                : "Request Reset"}
                    </button>
                </form>

                {authMode === "login" ? (
                    <button
                        type="button"
                        onClick={() => setAuthMode("forgot")}
                        className="text-center text-xs text-slate-400 underline hover:text-white"
                    >
                        Forgot password?
                    </button>
                ) : authMode === "forgot" ? (
                    <button
                        type="button"
                        onClick={() => setAuthMode("login")}
                        className="text-center text-xs text-slate-400 underline hover:text-white"
                    >
                        Back to Sign In
                    </button>
                ) : null}
            </div>
        )
    }

    return (
        <div className="flex w-full max-w-[540px] flex-col gap-4 rounded-xl border border-darkHover bg-dark/80 p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-darkHover pb-3">
                <div className="flex items-center gap-2">
                    <LuShieldCheck className="text-primary" size={20} />
                    <div>
                        <p className="text-sm font-semibold text-white">
                            {user.username}
                        </p>
                        <p className="text-xs text-slate-400">{user.email}</p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => logout().then(() => toast.success("Signed out"))}
                    className="flex items-center gap-1 rounded-md border border-gray-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-darkHover"
                >
                    <LuLogOut size={14} /> Sign Out
                </button>
            </div>

            <div className="flex rounded-lg bg-darkHover p-1 text-sm font-medium">
                <button
                    type="button"
                    onClick={() => setActiveTab("create")}
                    className={`flex-1 rounded-md py-2 ${
                        activeTab === "create"
                            ? "bg-primary text-black"
                            : "text-slate-300"
                    }`}
                >
                    Create Room (Admin)
                </button>
                <button
                    type="button"
                    onClick={() => setActiveTab("join")}
                    className={`flex-1 rounded-md py-2 ${
                        activeTab === "join"
                            ? "bg-primary text-black"
                            : "text-slate-300"
                    }`}
                >
                    Request to Join Room
                </button>
            </div>

            {activeTab === "create" ? (
                <div className="flex flex-col gap-3">
                    <form onSubmit={handleCreateRoom} className="flex flex-col gap-3">
                        <input
                            type="text"
                            placeholder="Room Name (e.g., OrbitX Development Team)"
                            value={roomName}
                            onChange={(e) => setRoomName(e.target.value)}
                            className="w-full rounded-md border border-gray-600 bg-darkHover px-3 py-2.5 text-white focus:border-primary focus:outline-none"
                            required
                        />
                        <button
                            type="submit"
                            disabled={submittingRoom}
                            className="flex items-center justify-center gap-2 rounded-md bg-primary py-2.5 font-semibold text-black disabled:opacity-60"
                        >
                            <LuPlus size={18} />
                            {submittingRoom
                                ? "Generating Secure Room..."
                                : "Create Room & Generate ID"}
                        </button>
                    </form>

                    {createdRoom && (
                        <div className="rounded-lg border border-primary/40 bg-darkHover p-4 text-sm">
                            <div className="mb-2 flex items-center justify-between">
                                <span className="font-semibold text-primary">
                                    Room Created (Role: ADMIN)
                                </span>
                                <span className="rounded bg-primary/20 px-2 py-0.5 font-mono text-xs text-primary">
                                    {createdRoom.room.roomCode}
                                </span>
                            </div>
                            <p className="text-slate-300">
                                Name: <strong>{createdRoom.room.name}</strong>
                            </p>
                            <div className="mt-3 flex flex-wrap gap-2">
                                <button
                                    type="button"
                                    onClick={() =>
                                        copyText(createdRoom.room.roomCode, "Room ID")
                                    }
                                    className="flex items-center gap-1 rounded bg-dark px-2.5 py-1.5 text-xs text-white hover:bg-black"
                                >
                                    <LuCopy size={13} /> Copy Room ID
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        copyText(
                                            createdRoom.invitationLink,
                                            "Invitation link",
                                        )
                                    }
                                    className="flex items-center gap-1 rounded bg-dark px-2.5 py-1.5 text-xs text-white hover:bg-black"
                                >
                                    <LuCopy size={13} /> Copy Invite Link
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        navigate(`/editor/${createdRoom.room.roomCode}`)
                                    }
                                    className="ml-auto flex items-center gap-1 rounded bg-primary px-3 py-1.5 text-xs font-semibold text-black"
                                >
                                    <LuCheck size={14} /> Enter Room
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            ) : (
                <form onSubmit={handleRequestJoin} className="flex flex-col gap-3">
                    <input
                        type="text"
                        placeholder="Enter Room ID (e.g., OX-7F92A81C)"
                        value={roomCodeInput}
                        onChange={(e) => setRoomCodeInput(e.target.value)}
                        className="w-full rounded-md border border-gray-600 bg-darkHover px-3 py-2.5 font-mono uppercase text-white focus:border-primary focus:outline-none"
                        required
                    />
                    <p className="text-xs text-slate-400">
                        Rooms are private. Your request will be sent to the room
                        administrator for approval.
                    </p>
                    <button
                        type="submit"
                        disabled={submittingRoom}
                        className="w-full rounded-md bg-primary py-2.5 font-semibold text-black disabled:opacity-60"
                    >
                        {submittingRoom ? "Sending Request..." : "Request Access"}
                    </button>
                </form>
            )}

            {(myRooms.length > 0 || myPendingRequests.length > 0) && (
                <div className="mt-2 border-t border-darkHover pt-3">
                    {myRooms.length > 0 && (
                        <div className="mb-3">
                            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                                Your Approved Rooms
                            </h3>
                            <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto">
                                {myRooms.map((room) => (
                                    <div
                                        key={room.id}
                                        className="flex items-center justify-between rounded bg-darkHover px-3 py-2 text-xs"
                                    >
                                        <div>
                                            <span className="font-semibold text-white">
                                                {room.name}
                                            </span>
                                            <span className="ml-2 font-mono text-primary">
                                                {room.roomCode}
                                            </span>
                                            <span className="ml-2 rounded bg-dark px-1.5 py-0.5 text-[10px] text-slate-300">
                                                {room.role}
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                navigate(`/editor/${room.roomCode}`)
                                            }
                                            className="rounded bg-primary px-2.5 py-1 font-semibold text-black"
                                        >
                                            Open
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {myPendingRequests.length > 0 && (
                        <div>
                            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                                Pending Access Requests
                            </h3>
                            <div className="flex max-h-28 flex-col gap-1.5 overflow-y-auto">
                                {myPendingRequests.map((req) => (
                                    <div
                                        key={req.id}
                                        className="flex items-center justify-between rounded bg-darkHover px-3 py-2 text-xs"
                                    >
                                        <span>
                                            Room{" "}
                                            <strong className="font-mono text-primary">
                                                {req.roomCode}
                                            </strong>{" "}
                                            — {req.status}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                navigate(`/editor/${req.roomCode}`)
                                            }
                                            className="rounded border border-slate-500 px-2 py-0.5 text-slate-200 hover:bg-dark"
                                        >
                                            Status
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}

export default FormComponent
