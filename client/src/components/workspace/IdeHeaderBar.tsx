import { useAppContext } from "@/context/AppContext"
import { useFileSystem } from "@/context/FileContext"
import { useRunCode } from "@/context/RunCodeContext"
import { useSocket } from "@/context/SocketContext"
import { useViews } from "@/context/ViewContext"
import { ACTIVITY_STATE } from "@/types/app"
import { SocketEvent } from "@/types/socket"
import { VIEWS } from "@/types/view"
import { toast } from "react-hot-toast"
import {
    LuPlay,
    LuSave,
    LuShare2,
    LuShieldCheck,
    LuTerminal,
    LuVideo,
} from "react-icons/lu"

interface IdeHeaderBarProps {
    isVideoOpen: boolean
    onToggleVideo: () => void
}

function IdeHeaderBar({ isVideoOpen, onToggleVideo }: IdeHeaderBarProps) {
    const {
        currentRoom,
        currentRole,
        pendingRequests,
        activityState,
        setActivityState,
    } = useAppContext()
    const { activeFile } = useFileSystem()
    const { runCode, isRunning, isConsoleOpen, setIsConsoleOpen } = useRunCode()
    const { setActiveView, setIsSidebarOpen } = useViews()
    const { socket } = useSocket()

    const pendingCount = pendingRequests.filter((r) => r.status === "PENDING").length

    const handleSave = () => {
        if (!activeFile) {
            toast.error("No active file to save")
            return
        }
        socket.emit(SocketEvent.SAVE_DOCUMENT, {
            fileId: activeFile.id,
        })
        toast.success(`Saved ${activeFile.name}`)
    }

    const handleShare = async () => {
        const shareUrl = window.location.href
        try {
            await navigator.clipboard.writeText(shareUrl)
            toast.success(
                currentRoom
                    ? `Copied room link (${currentRoom.roomCode})`
                    : "Copied room link",
            )
        } catch {
            toast.error("Unable to copy room link")
        }
    }

    const handleOpenAdmin = () => {
        setActiveView(VIEWS.ADMIN)
        setIsSidebarOpen(true)
    }

    const handleRunClick = () => {
        if (activityState === ACTIVITY_STATE.DRAWING) {
            setActivityState(ACTIVITY_STATE.CODING)
        }
        runCode()
    }

    return (
        <header className="flex h-12 w-full items-center justify-between border-b border-darkHover bg-dark px-3 text-sm text-white">
            {/* Project / Room breadcrumb */}
            <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-semibold text-white">
                    {currentRoom?.name || "OrbitX Workspace"}
                </span>
                {activeFile && (
                    <>
                        <span className="text-slate-500">/</span>
                        <span className="truncate font-mono text-xs text-slate-300">
                            {activeFile.name}
                        </span>
                    </>
                )}
                {currentRoom && (
                    <span className="hidden rounded bg-darkHover px-2 py-0.5 font-mono text-xs text-primary sm:inline-block">
                        {currentRoom.roomCode}
                    </span>
                )}
                {currentRole && (
                    <span className="hidden rounded border border-slate-700 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300 md:inline-block">
                        {currentRole}
                    </span>
                )}
            </div>

            {/* Action buttons: Save, Run, Share, Console, Admin */}
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={handleSave}
                    title="Save & sync active file (Ctrl+S)"
                    className="flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
                >
                    <LuSave size={14} />
                    <span className="hidden sm:inline">Save</span>
                </button>

                <button
                    type="button"
                    onClick={handleRunClick}
                    disabled={isRunning || !activeFile}
                    title="Run active file"
                    className="flex items-center gap-1.5 rounded-md border border-emerald-400/50 bg-emerald-500/20 px-3.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                >
                    <LuPlay size={14} className={isRunning ? "animate-pulse" : ""} />
                    <span>{isRunning ? "Running..." : "Run"}</span>
                </button>

                <button
                    type="button"
                    onClick={handleShare}
                    title="Copy room invite link"
                    className="flex items-center gap-1.5 rounded-md border border-purple-500/40 bg-purple-500/20 px-3 py-1.5 text-xs font-medium text-purple-200 transition hover:bg-purple-500/30"
                >
                    <LuShare2 size={14} />
                    <span className="hidden sm:inline">Share</span>
                </button>

                <button
                    type="button"
                    onClick={onToggleVideo}
                    title="Toggle Video Meet"
                    className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
                        isVideoOpen
                            ? "border-teal-400/60 bg-teal-500/20 text-teal-300"
                            : "border-slate-700 bg-darkHover text-slate-300 hover:text-white"
                    }`}
                >
                    <LuVideo size={14} />
                    <span className="hidden sm:inline">Meet</span>
                </button>

                <button
                    type="button"
                    onClick={() => setIsConsoleOpen(!isConsoleOpen)}
                    title="Toggle Output Console"
                    className={`flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs transition ${
                        isConsoleOpen
                            ? "border-primary/60 bg-primary/15 text-primary"
                            : "border-slate-700 bg-darkHover text-slate-300 hover:text-white"
                    }`}
                >
                    <LuTerminal size={14} />
                    <span className="hidden lg:inline">Console</span>
                </button>

                {currentRole === "ADMIN" && (
                    <button
                        type="button"
                        onClick={handleOpenAdmin}
                        title="Open Admin Dashboard"
                        className="relative flex items-center gap-1 rounded-md border border-primary/40 bg-darkHover px-2.5 py-1.5 text-xs text-primary hover:bg-slate-800"
                    >
                        <LuShieldCheck size={14} />
                        <span className="hidden md:inline">Admin</span>
                        {pendingCount > 0 && (
                            <span className="ml-0.5 rounded-full bg-primary px-1.5 text-[10px] font-bold text-black">
                                {pendingCount}
                            </span>
                        )}
                    </button>
                )}
            </div>
        </header>
    )
}

export default IdeHeaderBar
