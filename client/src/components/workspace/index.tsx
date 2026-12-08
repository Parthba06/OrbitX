import { useAppContext } from "@/context/AppContext"
import { useFileSystem } from "@/context/FileContext"
import { useRunCode } from "@/context/RunCodeContext"
import { useSettings } from "@/context/SettingContext"
import useResponsive from "@/hooks/useResponsive"
import { ACTIVITY_STATE } from "@/types/app"
import { useState } from "react"
import DrawingEditor from "../drawing/DrawingEditor"
import EditorComponent from "../editor/EditorComponent"
import IdeHeaderBar from "./IdeHeaderBar"
import VideoMeetWidget from "./VideoMeetWidget"

function WorkSpace() {
    const { viewHeight } = useResponsive()
    const { activityState, currentRoom, users } = useAppContext()
    const { activeFile } = useFileSystem()
    const { language } = useSettings()
    const { isConsoleOpen, setIsConsoleOpen } = useRunCode()
    const [isVideoOpen, setIsVideoOpen] = useState(false)

    return (
        <div
            className="absolute left-0 top-0 flex w-full max-w-full flex-grow flex-col overflow-hidden md:static"
            style={{ height: viewHeight }}
        >
            <IdeHeaderBar
                isVideoOpen={isVideoOpen}
                onToggleVideo={() => setIsVideoOpen((prev) => !prev)}
            />
            <div className="relative min-h-0 flex-1 overflow-hidden">
                {activityState === ACTIVITY_STATE.DRAWING ? (
                    <DrawingEditor />
                ) : (
                    <EditorComponent />
                )}
                <VideoMeetWidget
                    isOpen={isVideoOpen}
                    onClose={() => setIsVideoOpen(false)}
                />
            </div>
            <footer className="flex h-7 items-center justify-between border-t border-darkHover bg-dark px-3 text-[11px] text-slate-400">
                <div className="flex items-center gap-3">
                    <span>
                        Room:{" "}
                        <strong className="font-mono text-primary">
                            {currentRoom?.roomCode || "—"}
                        </strong>
                    </span>
                    {activeFile && (
                        <span>
                            File:{" "}
                            <strong className="text-slate-200">
                                {activeFile.name}
                            </strong>
                        </span>
                    )}
                    <span className="hidden sm:inline">
                        Language:{" "}
                        <strong className="text-slate-200">{language}</strong>
                    </span>
                </div>
                <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-emerald-400" />
                        {users.length} active
                    </span>
                    <button
                        type="button"
                        onClick={() => setIsConsoleOpen(!isConsoleOpen)}
                        className="hover:text-white"
                    >
                        {isConsoleOpen ? "Hide Console" : "Show Console"}
                    </button>
                </div>
            </footer>
        </div>
    )
}

export default WorkSpace
