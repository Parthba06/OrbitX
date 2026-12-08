import { useAppContext } from "@/context/AppContext"
import { useViews } from "@/context/ViewContext"
import { USER_CONNECTION_STATUS } from "@/types/user"
import { VIEWS } from "@/types/view"
import Avatar from "react-avatar"
import { LuPlus } from "react-icons/lu"

function ActiveUsersPanel() {
    const { users, currentUser, currentRole } = useAppContext()
    const { setActiveView, setIsSidebarOpen } = useViews()

    const openMembersOrAdmin = () => {
        setActiveView(currentRole === "ADMIN" ? VIEWS.ADMIN : VIEWS.CLIENTS)
        setIsSidebarOpen(true)
    }

    return (
        <div className="hidden border-t border-slate-700/80 bg-[#171a21] px-3 py-2.5 md:block">
            <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Active Users ({users.length})
                </span>
                <button
                    type="button"
                    onClick={openMembersOrAdmin}
                    title={
                        currentRole === "ADMIN"
                            ? "Manage Room & Requests"
                            : "View Members"
                    }
                    className="rounded p-1 text-slate-400 hover:bg-darkHover hover:text-white"
                >
                    <LuPlus size={14} />
                </button>
            </div>

            <div className="flex max-h-36 flex-col gap-2 overflow-y-auto pr-1">
                {users.length === 0 ? (
                    <p className="text-xs text-slate-500">No active users</p>
                ) : (
                    users.map((user) => {
                        const isOnline =
                            user.status === USER_CONNECTION_STATUS.ONLINE
                        const isSelf = user.username === currentUser.username
                        const badgeText =
                            user.role === "ADMIN"
                                ? "ADMIN"
                                : user.role === "MODERATOR"
                                  ? "MOD"
                                  : isOnline
                                    ? "ONLINE"
                                    : "OFFLINE"

                        const badgeClass =
                            user.role === "ADMIN"
                                ? "bg-purple-500/20 text-purple-300 border-purple-500/40"
                                : user.role === "MODERATOR"
                                  ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40"
                                  : isOnline
                                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                                    : "bg-slate-700/60 text-slate-400 border-slate-600"

                        return (
                            <div
                                key={user.socketId}
                                className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 hover:bg-darkHover/60"
                            >
                                <div className="flex min-w-0 items-center gap-2">
                                    <div className="relative shrink-0">
                                        <Avatar
                                            name={user.username}
                                            size="28"
                                            round="9999px"
                                        />
                                        <span
                                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border border-[#171a21] ${
                                                isOnline
                                                    ? "bg-emerald-400"
                                                    : "bg-amber-400"
                                            }`}
                                        />
                                    </div>
                                    <div className="min-w-0 leading-tight">
                                        <p className="truncate text-xs font-medium text-white">
                                            {user.username}
                                            {isSelf ? " (You)" : ""}
                                        </p>
                                        <p className="text-[10px] text-slate-400">
                                            {isOnline ? "ONLINE" : "AWAY"}
                                        </p>
                                    </div>
                                </div>

                                <span
                                    className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass}`}
                                >
                                    {badgeText}
                                </span>
                            </div>
                        )
                    })
                )}
            </div>
        </div>
    )
}

export default ActiveUsersPanel
