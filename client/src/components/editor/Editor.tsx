import { useAppContext } from "@/context/AppContext"
import { useFileSystem } from "@/context/FileContext"
import { useSettings } from "@/context/SettingContext"
import { useSocket } from "@/context/SocketContext"
import usePageEvents from "@/hooks/usePageEvents"
import { editorThemes } from "@/resources/Themes"
import { YjsSocketProvider } from "@/services/yjsSocketProvider"
import { FileSystemItem } from "@/types/file"
import { color } from "@uiw/codemirror-extensions-color"
import { hyperLink } from "@uiw/codemirror-extensions-hyper-link"
import { LanguageName, loadLanguage } from "@uiw/codemirror-extensions-langs"
import CodeMirror, {
    Extension,
    ViewUpdate,
    scrollPastEnd,
} from "@uiw/react-codemirror"
import { useEffect, useMemo, useRef, useState } from "react"
import toast from "react-hot-toast"
import { yCollab } from "y-codemirror.next"

function Editor() {
    const { currentUser, currentRoom } = useAppContext()
    const { activeFile, setActiveFile, updateFileContent } = useFileSystem()
    const { theme, language, fontSize } = useSettings()
    const { socket } = useSocket()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const editorRef = useRef<any>(null)
    const [provider, setProvider] = useState<YjsSocketProvider | null>(null)
    const initialContentRef = useRef<string>(activeFile?.content ?? "")
    initialContentRef.current = activeFile?.content ?? ""

    const sharedRoomCode =
        currentRoom?.roomCode || currentUser.roomCode || currentUser.roomId

    useEffect(() => {
        if (!activeFile?.id || !sharedRoomCode || !currentUser.username) {
            setProvider(null)
            return
        }

        const nextProvider = new YjsSocketProvider(
            socket,
            activeFile.id,
            sharedRoomCode,
            currentUser.username,
            initialContentRef.current,
        )
        setProvider(nextProvider)

        return () => {
            nextProvider.destroy()
        }
    }, [socket, activeFile?.id, sharedRoomCode, currentUser.username])

    // Start Yjs sync only after CodeMirror + yCollab have mounted for this provider
    useEffect(() => {
        if (!provider) return
        provider.startSync()
    }, [provider])

    useEffect(() => {
        if (!provider || !activeFile) return
        const observer = () => {
            const content = provider.text.toString()
            updateFileContent(activeFile.id, content)
            setActiveFile({ ...activeFile, content })
        }
        provider.text.observe(observer)
        return () => provider.text.unobserve(observer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [provider, activeFile?.id])

    const onCodeChange = (code: string, _view: ViewUpdate) => {
        if (!activeFile) return

        const file: FileSystemItem = { ...activeFile, content: code }
        setActiveFile(file)
        updateFileContent(activeFile.id, code)
    }

    usePageEvents()

    const extensions = useMemo(() => {
        const list: Extension[] = [color, hyperLink, scrollPastEnd()]
        if (provider) {
            list.push(yCollab(provider.text, provider.awareness))
        }
        const langExt = loadLanguage(language.toLowerCase() as LanguageName)
        if (langExt) {
            list.push(langExt)
        }
        return list
    }, [language, provider])

    useEffect(() => {
        const langExt = loadLanguage(language.toLowerCase() as LanguageName)
        if (!langExt) {
            toast.error(
                "Syntax highlighting is unavailable for this language. Please adjust the editor settings; it may be listed under a different name.",
                { duration: 5000 },
            )
        }
    }, [language])

    if (!provider) {
        return (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">
                Connecting shared document...
            </div>
        )
    }

    return (
        <CodeMirror
            key={provider.documentId}
            ref={editorRef}
            theme={editorThemes[theme]}
            onChange={onCodeChange}
            extensions={extensions}
            minHeight="100%"
            maxWidth="100vw"
            style={{
                fontSize: fontSize + "px",
                height: "100%",
                position: "relative",
            }}
        />
    )
}

export default Editor
