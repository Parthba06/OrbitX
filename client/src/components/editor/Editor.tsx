import { useAppContext } from "@/context/AppContext"
import { useFileSystem } from "@/context/FileContext"
import { useSettings } from "@/context/SettingContext"
import { useSocket } from "@/context/SocketContext"
import usePageEvents from "@/hooks/usePageEvents"
import useResponsive from "@/hooks/useResponsive"
import { editorThemes } from "@/resources/Themes"
import { FileSystemItem } from "@/types/file"
import { SocketEvent } from "@/types/socket"
import { color } from "@uiw/codemirror-extensions-color"
import { hyperLink } from "@uiw/codemirror-extensions-hyper-link"
import { LanguageName, loadLanguage } from "@uiw/codemirror-extensions-langs"
import CodeMirror, {
    Extension,
    ViewUpdate,
    scrollPastEnd,
} from "@uiw/react-codemirror"
import { EditorView } from "@codemirror/view"
import { useEffect, useMemo, useState, useRef, useCallback } from "react"
import toast from "react-hot-toast"
import { collaborativeHighlighting, updateRemoteUsers } from "./collaborativeHighlighting"

function Editor() {
    const { users, currentUser } = useAppContext()
    const { activeFile, setActiveFile, updateFileContent } = useFileSystem()
    const { theme, language, fontSize } = useSettings()
    const { socket } = useSocket()
    const { viewHeight } = useResponsive()
    const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const filteredUsers = useMemo(
        () =>
            users.filter(
                (u) =>
                    u.username !== currentUser.username &&
                    (!u.currentFile || u.currentFile === activeFile?.id),
            ),
        [users, currentUser.username, activeFile?.id],
    )
    const [extensions, setExtensions] = useState<Extension[]>([])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const editorRef = useRef<any>(null)
    const lastCursorPositionRef = useRef<number>(0)
    const lastSelectionRef = useRef<{ start?: number; end?: number }>({})
    const cursorMoveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    )

    const onCodeChange = (code: string, view: ViewUpdate) => {
        if (!activeFile) return

        const file: FileSystemItem = { ...activeFile, content: code }
        setActiveFile(file)
        updateFileContent(activeFile.id, code)

        // Get cursor position and selection range
        const selection = view.state?.selection?.main
        const cursorPosition = selection?.head || 0
        const selectionStart = selection?.from
        const selectionEnd = selection?.to

        // Emit cursor and selection data
        socket.emit(SocketEvent.TYPING_START, {
            cursorPosition,
            selectionStart,
            selectionEnd,
            currentFile: activeFile.id,
        })
        socket.emit(SocketEvent.FILE_UPDATED, {
            fileId: activeFile.id,
            newContent: code,
        })

        if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current)
        }

        typingTimeoutRef.current = setTimeout(
            () => socket.emit(SocketEvent.TYPING_PAUSE),
            1000,
        )
    }

    // Handle cursor/selection changes without typing
    const handleSelectionChange = useCallback(
        (view: ViewUpdate) => {
            if (!view.selectionSet || !activeFile?.id) return

            const selection = view.state?.selection?.main
            const cursorPosition = selection?.head || 0
            const selectionStart = selection?.from
            const selectionEnd = selection?.to

            const cursorChanged =
                cursorPosition !== lastCursorPositionRef.current
            const selectionChanged =
                selectionStart !== lastSelectionRef.current.start ||
                selectionEnd !== lastSelectionRef.current.end

            if (cursorChanged || selectionChanged) {
                lastCursorPositionRef.current = cursorPosition
                lastSelectionRef.current = {
                    start: selectionStart,
                    end: selectionEnd,
                }

                if (cursorMoveTimeoutRef.current) {
                    clearTimeout(cursorMoveTimeoutRef.current)
                }

                // Debounce cursor move events
                cursorMoveTimeoutRef.current = setTimeout(() => {
                    socket.emit(SocketEvent.CURSOR_MOVE, {
                        cursorPosition,
                        selectionStart,
                        selectionEnd,
                        currentFile: activeFile.id,
                    })
                }, 100)
            }
        },
        [activeFile?.id, socket],
    )

    // Notify peers when active file changes
    useEffect(() => {
        if (!activeFile?.id) return
        socket.emit(SocketEvent.CURSOR_MOVE, {
            cursorPosition: lastCursorPositionRef.current,
            selectionStart: lastSelectionRef.current.start,
            selectionEnd: lastSelectionRef.current.end,
            currentFile: activeFile.id,
        })
    }, [activeFile?.id, socket])

    // Cleanup timers on unmount
    useEffect(() => {
        return () => {
            if (typingTimeoutRef.current) {
                clearTimeout(typingTimeoutRef.current)
            }
            if (cursorMoveTimeoutRef.current) {
                clearTimeout(cursorMoveTimeoutRef.current)
            }
        }
    }, [])

    // Listen wheel event to zoom in/out and prevent page reload
    usePageEvents()

    useEffect(() => {
        const extensions = [
            color,
            hyperLink,
            collaborativeHighlighting(),
            EditorView.updateListener.of(handleSelectionChange),
            scrollPastEnd(),
        ]
        const langExt = loadLanguage(language.toLowerCase() as LanguageName)
        if (langExt) {
            extensions.push(langExt)
        } else {
            toast.error(
                "Syntax highlighting is unavailable for this language. Please adjust the editor settings; it may be listed under a different name.",
                {
                    duration: 5000,
                },
            )
        }

        setExtensions(extensions)
    }, [language, handleSelectionChange])

    // Update remote users when filteredUsers changes
    useEffect(() => {
        if (editorRef.current?.view) {
            editorRef.current.view.dispatch({
                effects: updateRemoteUsers.of(filteredUsers),
            })
        }
    }, [filteredUsers])

    return (
        <CodeMirror
            ref={editorRef}
            theme={editorThemes[theme]}
            onChange={onCodeChange}
            value={activeFile?.content ?? ""}
            extensions={extensions}
            minHeight="100%"
            maxWidth="100vw"
            style={{
                fontSize: fontSize + "px",
                height: viewHeight,
                position: "relative",
            }}
        />
    )
}

export default Editor
