import backendApi from "@/api/backendApi"
import { useAppContext } from "@/context/AppContext"
import { useSocket } from "@/context/SocketContext"
import useResponsive from "@/hooks/useResponsive"
import {
    AuditLogEntry,
    InvitationInfo,
    JoinRequestInfo,
    RoomMemberInfo,
    RoomSummary,
} from "@/types/room"
import { SocketEvent } from "@/types/socket"
import { USER_STATUS } from "@/types/user"
import { AxiosError } from "axios"
import { useCallback, useEffect, useState } from "react"
import { toast } from "react-hot-toast"
import {
    LuCheck,
    LuCopy,
    LuRefreshCw,
    LuShieldAlert,
    LuTrash2,
    LuUserCheck,
    LuUserX,
    LuX,
} from "react-icons/lu"
import { useNavigate } from "react-router-dom"

type AdminTab = "overview" | "requests" | "members" | "settings" | "audit"

function AdminDashboardView() {
    const navigate = useNavigate()
    const { viewHeight } = useResponsive()
    const {
        currentRoom,
        setCurrentRoom,
        currentRole,
        users,
        pendingRequests,
        setPendingRequests,
        setRoomMembers,
        setStatus,
    } = useAppContext()
    const { socket } = useSocket()

    const [activeTab, setActiveTab] = useState<AdminTab>("requests")
    const [loading, setLoading] = useState(false)
    const [allMembers, setAllMembers] = useState<RoomMemberInfo[]>([])
    const [allRequests, setAllRequests] = useState<JoinRequestInfo[]>([])
    const [invitations, setInvitations] = useState<InvitationInfo[]>([])
    const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([])
    const [latestInviteLink, setLatestInviteLink] = useState<string | null>(null)
    const [editRoomName, setEditRoomName] = useState(currentRoom?.name || "")

    const roomCode = currentRoom?.roomCode || ""

    const loadDashboard = useCallback(async () => {
        if (!roomCode || currentRole !== "ADMIN") return
        setLoading(true)
        try {
            const res = await backendApi.get<{
                room: RoomSummary
                members: RoomMemberInfo[]
                joinRequests: JoinRequestInfo[]
                invitations: InvitationInfo[]
                auditLogs: AuditLogEntry[]
            }>(`/rooms/${encodeURIComponent(roomCode)}/dashboard`)

            setCurrentRoom(res.data.room)
            setEditRoomName(res.data.room.name)
            setAllMembers(res.data.members)
            setRoomMembers(res.data.members.filter((m) => m.status === "ACTIVE"))
            setAllRequests(res.data.joinRequests)
            setPendingRequests(
                res.data.joinRequests.filter((r) => r.status === "PENDING"),
            )
            setInvitations(res.data.invitations)
            setAuditLogs(res.data.auditLogs)
        } catch (err) {
            const msg =
                err instanceof AxiosError
                    ? (err.response?.data as { error?: string } | undefined)?.error
                    : undefined
            toast.error(msg || "Failed to load admin dashboard")
        } finally {
            setLoading(false)
        }
    }, [
        currentRole,
        roomCode,
        setCurrentRoom,
        setPendingRequests,
        setRoomMembers,
    ])

    useEffect(() => {
        loadDashboard()
    }, [loadDashboard])

    useEffect(() => {
        if (currentRole !== "ADMIN") return
        const refresh = () => {
            loadDashboard()
        }
        socket.on(SocketEvent.JOIN_REQUEST_CREATED, refresh)
        socket.on(SocketEvent.MEMBER_JOINED, refresh)
        socket.on(SocketEvent.MEMBER_LEFT, refresh)
        socket.on(SocketEvent.MEMBER_REMOVED, refresh)
        return () => {
            socket.off(SocketEvent.JOIN_REQUEST_CREATED, refresh)
            socket.off(SocketEvent.MEMBER_JOINED, refresh)
            socket.off(SocketEvent.MEMBER_LEFT, refresh)
            socket.off(SocketEvent.MEMBER_REMOVED, refresh)
        }
    }, [currentRole, loadDashboard, socket])

    if (currentRole !== "ADMIN" || !currentRoom) {
        return (
            <div className="p-4 text-sm text-slate-300" style={{ height: viewHeight }}>
                Administrator access required.
            </div>
        )
    }

    const pendingList = allRequests.filter((r) => r.status === "PENDING")
    const historyRequests = allRequests.filter((r) => r.status !== "PENDING")
    const activeMembers = allMembers.filter((m) => m.status === "ACTIVE")
    const inactiveMembers = allMembers.filter((m) => m.status !== "ACTIVE")

    const handleApprove = async (
        requestId: string,
        role: "MEMBER" | "MODERATOR" = "MEMBER",
    ) => {
        try {
            await backendApi.post(
                `/rooms/${encodeURIComponent(roomCode)}/join-requests/${encodeURIComponent(requestId)}/approve`,
                { role },
            )
            toast.success(`Approved as ${role}`)
            await loadDashboard()
        } catch (err) {
            const msg =
                err instanceof AxiosError
                    ? (err.response?.data as { error?: string } | undefined)?.error
                    : undefined
            toast.error(msg || "Approval failed")
        }
    }

    const handleReject = async (requestId: string) => {
        try {
            await backendApi.post(
                `/rooms/${encodeURIComponent(roomCode)}/join-requests/${encodeURIComponent(requestId)}/reject`,
            )
            toast.success("Request rejected")
            await loadDashboard()
        } catch (err) {
            const msg =
                err instanceof AxiosError
                    ? (err.response?.data as { error?: string } | undefined)?.error
                    : undefined
            toast.error(msg || "Rejection failed")
        }
    }

    const handleRemoveMember = async (
        userId: string,
        username: string,
        revoke: boolean,
    ) => {
        const actionLabel = revoke ? "revoke access for" : "remove"
        if (!confirm(`Are you sure you want to ${actionLabel} ${username}?`)) return
        try {
            await backendApi.delete(
                `/rooms/${encodeURIComponent(roomCode)}/members/${encodeURIComponent(userId)}`,
                { params: { revoke: revoke ? "true" : "false" } },
            )
            toast.success(
                revoke
                    ? `Revoked access for ${username}`
                    : `Removed ${username}`,
            )
            await loadDashboard()
        } catch (err) {
            const msg =
                err instanceof AxiosError
                    ? (err.response?.data as { error?: string } | undefined)?.error
                    : undefined
            toast.error(msg || "Action failed")
        }
    }

    const handleRoleChange = async (
        userId: string,
        role: "MEMBER" | "MODERATOR",
    ) => {
        try {
            await backendApi.patch(
                `/rooms/${encodeURIComponent(roomCode)}/members/${encodeURIComponent(userId)}/role`,
                { role },
            )
            toast.success(`Role updated to ${role}`)
            await loadDashboard()
        } catch (err) {
            const msg =
                err instanceof AxiosError
                    ? (err.response?.data as { error?: string } | undefined)?.error
                    : undefined
            toast.error(msg || "Unable to update role")
        }
    }

    const handleUpdateSettings = async (payload: {
        name?: string
        status?: "ACTIVE" | "CLOSED"
        allowJoinRequests?: boolean
    }) => {
        if (
            payload.status === "CLOSED" &&
            !confirm("Close this room? All non-admin members will be disconnected.")
        ) {
            return
        }
        try {
            await backendApi.patch(`/rooms/${encodeURIComponent(roomCode)}`, payload)
            toast.success("Room settings updated")
            await loadDashboard()
        } catch (err) {
            const msg =
                err instanceof AxiosError
                    ? (err.response?.data as { error?: string } | undefined)?.error
                    : undefined
            toast.error(msg || "Failed to update room settings")
        }
    }

    const handleRegenerateInvite = async () => {
        try {
            const res = await backendApi.post<{ invitationToken: string }>(
                `/rooms/${encodeURIComponent(roomCode)}/invitations/regenerate`,
            )
            const link = `${window.location.origin}/editor/${roomCode}?invite=${encodeURIComponent(res.data.invitationToken)}`
            setLatestInviteLink(link)
            await navigator.clipboard.writeText(link)
            toast.success("New invitation link generated & copied")
            await loadDashboard()
        } catch {
            toast.error("Failed to regenerate invitation link")
        }
    }

    const handleRevokeInvites = async () => {
        if (!confirm("Revoke all active invitation links for this room?")) return
        try {
            await backendApi.post(
                `/rooms/${encodeURIComponent(roomCode)}/invitations/revoke`,
            )
            setLatestInviteLink(null)
            toast.success("All invitation links revoked")
            await loadDashboard()
        } catch {
            toast.error("Failed to revoke invitations")
        }
    }

    const handleDeleteRoom = async () => {
        if (
            !confirm(
                `Permanently delete room ${roomCode}? This cannot be undone and removes everyone.`,
            )
        ) {
            return
        }
        try {
            await backendApi.delete(`/rooms/${encodeURIComponent(roomCode)}`)
            toast.success("Room deleted")
            setStatus(USER_STATUS.INITIAL)
            setCurrentRoom(null)
            navigate("/", { replace: true })
        } catch {
            toast.error("Failed to delete room")
        }
    }

    const copyValue = async (val: string, label: string) => {
        try {
            await navigator.clipboard.writeText(val)
            toast.success(`${label} copied`)
        } catch {
            toast.error("Copy failed")
        }
    }

    return (
        <div
            className="flex flex-col gap-2 overflow-hidden p-4 text-xs text-white"
            style={{ height: viewHeight }}
        >
            <div className="flex items-center justify-between">
                <h1 className="view-title mb-0 text-base">Admin Dashboard</h1>
                <button
                    type="button"
                    onClick={loadDashboard}
                    title="Refresh Dashboard"
                    className="rounded p-1 hover:bg-darkHover"
                >
                    <LuRefreshCw
                        size={15}
                        className={loading ? "animate-spin text-primary" : ""}
                    />
                </button>
            </div>

            <div className="grid grid-cols-5 gap-1 rounded bg-darkHover p-1 text-[11px]">
                {(
                    [
                        ["requests", `Req (${pendingRequests.length || pendingList.length})`],
                        ["members", `Mem (${activeMembers.length})`],
                        ["overview", "Info"],
                        ["settings", "Config"],
                        ["audit", "Audit"],
                    ] as Array<[AdminTab, string]>
                ).map(([tab, label]) => (
                    <button
                        key={tab}
                        type="button"
                        onClick={() => setActiveTab(tab)}
                        className={`rounded py-1 font-medium ${
                            activeTab === tab
                                ? "bg-primary text-black"
                                : "text-slate-300 hover:text-white"
                        }`}
                    >
                        {label}
                    </button>
                ))}
            </div>

            <div className="flex-grow overflow-y-auto pr-1">
                {activeTab === "overview" && (
                    <div className="flex flex-col gap-2 rounded-md bg-darkHover p-3">
                        <p>
                            <span className="text-slate-400">Room Name:</span>{" "}
                            <strong>{currentRoom.name}</strong>
                        </p>
                        <p>
                            <span className="text-slate-400">Room ID:</span>{" "}
                            <span className="font-mono text-primary">
                                {currentRoom.roomCode}
                            </span>
                        </p>
                        <p>
                            <span className="text-slate-400">Admin:</span>{" "}
                            {currentRoom.ownerUsername}
                        </p>
                        <p>
                            <span className="text-slate-400">Members:</span>{" "}
                            {activeMembers.length} ({users.length} online)
                        </p>
                        <p>
                            <span className="text-slate-400">Status:</span>{" "}
                            <span
                                className={
                                    currentRoom.status === "ACTIVE"
                                        ? "text-primary"
                                        : "text-amber-400"
                                }
                            >
                                {currentRoom.status}
                            </span>
                        </p>
                        <p>
                            <span className="text-slate-400">Created:</span>{" "}
                            {new Date(currentRoom.createdAt).toLocaleString()}
                        </p>
                        <p>
                            <span className="text-slate-400">Active Invites:</span>{" "}
                            {invitations.filter((i) => !i.revokedAt).length}
                        </p>

                        <div className="mt-2 flex flex-col gap-1.5">
                            <button
                                type="button"
                                onClick={() => copyValue(roomCode, "Room ID")}
                                className="flex items-center justify-center gap-1 rounded bg-dark py-1.5 hover:bg-black"
                            >
                                <LuCopy size={13} /> Copy Room ID
                            </button>
                            <button
                                type="button"
                                onClick={() =>
                                    copyValue(
                                        latestInviteLink ||
                                            `${window.location.origin}/editor/${roomCode}`,
                                        "Invitation link",
                                    )
                                }
                                className="flex items-center justify-center gap-1 rounded bg-dark py-1.5 hover:bg-black"
                            >
                                <LuCopy size={13} /> Copy Room Link
                            </button>
                            <button
                                type="button"
                                onClick={handleRegenerateInvite}
                                className="flex items-center justify-center gap-1 rounded bg-primary py-1.5 font-semibold text-black"
                            >
                                <LuRefreshCw size={13} /> Regenerate Invite Link
                            </button>
                        </div>
                    </div>
                )}

                {activeTab === "requests" && (
                    <div className="flex flex-col gap-3">
                        <div>
                            <h3 className="mb-1.5 font-semibold text-primary">
                                Pending Requests ({pendingList.length})
                            </h3>
                            {pendingList.length === 0 ? (
                                <p className="rounded bg-darkHover p-2 text-slate-400">
                                    No pending requests.
                                </p>
                            ) : (
                                <div className="flex flex-col gap-2">
                                    {pendingList.map((req) => (
                                        <div
                                            key={req.id}
                                            className="rounded border border-slate-700 bg-darkHover p-2.5"
                                        >
                                            <div className="flex items-center justify-between">
                                                <span className="font-semibold text-white">
                                                    {req.username}
                                                </span>
                                                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                                                    {req.status}
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-slate-400">
                                                {req.email}
                                            </p>
                                            <p className="mt-0.5 text-[10px] text-slate-500">
                                                Requested:{" "}
                                                {new Date(
                                                    req.requestedAt,
                                                ).toLocaleString()}
                                            </p>
                                            <div className="mt-2 flex gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        handleApprove(req.id, "MEMBER")
                                                    }
                                                    className="flex flex-1 items-center justify-center gap-1 rounded bg-primary py-1 font-semibold text-black"
                                                >
                                                    <LuCheck size={12} /> Approve
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        handleApprove(
                                                            req.id,
                                                            "MODERATOR",
                                                        )
                                                    }
                                                    className="rounded bg-slate-700 px-2 py-1 text-[11px] hover:bg-slate-600"
                                                    title="Approve as Moderator"
                                                >
                                                    Mod
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        handleReject(req.id)
                                                    }
                                                    className="flex items-center justify-center gap-1 rounded bg-danger px-2.5 py-1 font-semibold text-white"
                                                >
                                                    <LuX size={12} /> Reject
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {historyRequests.length > 0 && (
                            <div>
                                <h3 className="mb-1.5 font-semibold text-slate-300">
                                    Reviewed History
                                </h3>
                                <div className="flex flex-col gap-1.5">
                                    {historyRequests.slice(0, 15).map((req) => (
                                        <div
                                            key={req.id}
                                            className="flex items-center justify-between rounded bg-darkHover px-2.5 py-1.5 text-[11px]"
                                        >
                                            <span>{req.username}</span>
                                            <span
                                                className={
                                                    req.status === "APPROVED"
                                                        ? "text-primary"
                                                        : "text-danger"
                                                }
                                            >
                                                {req.status}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {activeTab === "members" && (
                    <div className="flex flex-col gap-2">
                        {activeMembers.map((member) => {
                            const isOnline = users.some(
                                (u) => u.userId === member.userId,
                            )
                            return (
                                <div
                                    key={member.id}
                                    className="rounded bg-darkHover p-2.5"
                                >
                                    <div className="flex items-center justify-between">
                                        <span className="font-semibold">
                                            {member.username}
                                            <span
                                                className={`ml-1.5 inline-block h-2 w-2 rounded-full ${
                                                    isOnline
                                                        ? "bg-green-500"
                                                        : "bg-slate-500"
                                                }`}
                                            />
                                        </span>
                                        <span className="rounded bg-dark px-1.5 py-0.5 text-[10px] text-primary">
                                            {member.role}
                                        </span>
                                    </div>
                                    <p className="text-[10px] text-slate-400">
                                        {member.email}
                                    </p>
                                    {member.role !== "ADMIN" && (
                                        <div className="mt-2 flex flex-wrap gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    handleRoleChange(
                                                        member.userId,
                                                        member.role === "MODERATOR"
                                                            ? "MEMBER"
                                                            : "MODERATOR",
                                                    )
                                                }
                                                className="flex items-center gap-1 rounded bg-dark px-2 py-1 text-[10px] hover:bg-black"
                                            >
                                                <LuUserCheck size={11} />
                                                {member.role === "MODERATOR"
                                                    ? "Demote"
                                                    : "Make Mod"}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    handleRemoveMember(
                                                        member.userId,
                                                        member.username,
                                                        false,
                                                    )
                                                }
                                                className="flex items-center gap-1 rounded bg-slate-700 px-2 py-1 text-[10px] hover:bg-slate-600"
                                            >
                                                <LuUserX size={11} /> Remove
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    handleRemoveMember(
                                                        member.userId,
                                                        member.username,
                                                        true,
                                                    )
                                                }
                                                className="flex items-center gap-1 rounded bg-danger px-2 py-1 text-[10px] text-white"
                                            >
                                                <LuShieldAlert size={11} /> Revoke
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )
                        })}

                        {inactiveMembers.length > 0 && (
                            <div className="mt-2">
                                <h4 className="mb-1 text-[11px] font-semibold text-slate-400">
                                    Removed / Revoked Access History
                                </h4>
                                {inactiveMembers.map((m) => (
                                    <div
                                        key={m.id}
                                        className="mb-1 flex justify-between rounded bg-darkHover/60 px-2 py-1 text-[11px] text-slate-400"
                                    >
                                        <span>{m.username}</span>
                                        <span className="text-danger">{m.status}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {activeTab === "settings" && (
                    <div className="flex flex-col gap-3 rounded bg-darkHover p-3">
                        <div>
                            <label className="mb-1 block text-slate-300">
                                Room Name
                            </label>
                            <div className="flex gap-1.5">
                                <input
                                    type="text"
                                    value={editRoomName}
                                    onChange={(e) => setEditRoomName(e.target.value)}
                                    className="w-full rounded bg-dark px-2 py-1.5 text-white outline-none"
                                />
                                <button
                                    type="button"
                                    onClick={() =>
                                        handleUpdateSettings({ name: editRoomName })
                                    }
                                    className="rounded bg-primary px-3 font-semibold text-black"
                                >
                                    Save
                                </button>
                            </div>
                        </div>

                        <label className="flex items-center justify-between rounded bg-dark p-2">
                            <span>Allow New Join Requests</span>
                            <input
                                type="checkbox"
                                checked={currentRoom.allowJoinRequests}
                                onChange={(e) =>
                                    handleUpdateSettings({
                                        allowJoinRequests: e.target.checked,
                                    })
                                }
                            />
                        </label>

                        <button
                            type="button"
                            onClick={() =>
                                handleUpdateSettings({
                                    status:
                                        currentRoom.status === "ACTIVE"
                                            ? "CLOSED"
                                            : "ACTIVE",
                                })
                            }
                            className="rounded bg-amber-500 py-2 font-semibold text-black"
                        >
                            {currentRoom.status === "ACTIVE"
                                ? "Close Room"
                                : "Reopen Room"}
                        </button>

                        <button
                            type="button"
                            onClick={handleRevokeInvites}
                            className="rounded bg-slate-700 py-2 font-semibold text-white hover:bg-slate-600"
                        >
                            Revoke All Invitation Links
                        </button>

                        <button
                            type="button"
                            onClick={handleDeleteRoom}
                            className="mt-2 flex items-center justify-center gap-1 rounded bg-danger py-2 font-semibold text-white"
                        >
                            <LuTrash2 size={14} /> Delete Room
                        </button>
                    </div>
                )}

                {activeTab === "audit" && (
                    <div className="flex flex-col gap-1.5">
                        {auditLogs.length === 0 ? (
                            <p className="rounded bg-darkHover p-2 text-slate-400">
                                No audit logs yet.
                            </p>
                        ) : (
                            auditLogs.map((log) => (
                                <div
                                    key={log.id}
                                    className="rounded bg-darkHover p-2 text-[11px]"
                                >
                                    <div className="flex justify-between font-semibold">
                                        <span className="text-primary">
                                            {log.action}
                                        </span>
                                        <span className="text-[10px] text-slate-400">
                                            {new Date(
                                                log.createdAt,
                                            ).toLocaleTimeString()}
                                        </span>
                                    </div>
                                    <p className="text-slate-300">
                                        Actor: {log.actorUsername || "system"}
                                        {log.targetUsername
                                            ? ` → Target: ${log.targetUsername}`
                                            : ""}
                                    </p>
                                </div>
                            ))
                        )}
                    </div>
                )}
            </div>
        </div>
    )
}

export default AdminDashboardView
