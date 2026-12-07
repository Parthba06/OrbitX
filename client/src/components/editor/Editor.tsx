import { useAppContext } from "@/context/AppContext"
import { useFileSystem } from "@/context/FileContext"
import { useSettings } from "@/context/SettingContext"
import { useSocket } from "@/context/SocketContext"
import usePageEvents from "@/hooks/usePageEvents"
import useResponsive from "@/hooks/useResponsive"
import { editorThemes } from "@/resources/Themes"
import { FileSystemItem } from "@/types/file"
import { color } from "@uiw/codemirror-extensions-color"
import { hyperLink } from "@uiw/codemirror-extensions-hyper-link"
import { LanguageName, loadLanguage } from "@uiw/codemirror-extensions-langs"
import CodeMirror, {
    Extension,
    ViewUpdate,
    scrollPastEnd,
} from "@uiw/react-codemirror"
import { useEffect, useMemo, useState, useRef } from "react"
import toast from "react-hot-toast"
import { yCollab } from "y-codemirror.next"
import { YjsSocketProvider } from "@/services/yjsSocketProvider"

function Editor() {
    const { currentUser } = useAppContext()
    const { activeFile, setActiveFile, updateFileContent } = useFileSystem()
    const { theme, language, fontSize } = useSettings()
    const { socket } = useSocket()
    const { viewHeight } = useResponsive()
    const [extensions, setExtensions] = useState<Extension[]>([])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const editorRef = useRef<any>(null)
    const provider = useMemo(() => {
        if (!activeFile?.id || !currentUser.roomId || !currentUser.username) return null
        return new YjsSocketProvider(
            socket,
            activeFile.id,
            currentUser.roomId,
            currentUser.username,
            activeFile.content ?? "",
        )
    }, [socket, activeFile?.id, currentUser.roomId, currentUser.username])

    useEffect(() => () => provider?.destroy(), [provider])

    useEffect(() => {
        if (!provider || !activeFile) return
        const observer = () => {
            const content = provider.text.toString()
            updateFileContent(activeFile.id, content)
            setActiveFile({ ...activeFile, content })
        }
        provider.text.observe(observer)
        return () => provider.text.unobserve(observer)
    }, [provider, activeFile?.id])

    const onCodeChange = (code: string, _view: ViewUpdate) => {
        if (!activeFile) return

        const file: FileSystemItem = { ...activeFile, content: code }
        setActiveFile(file)
        updateFileContent(activeFile.id, code)
    }

    // Listen wheel event to zoom in/out and prevent page reload
    usePageEvents()

    useEffect(() => {
        const extensions = [
            color,
            hyperLink,
            scrollPastEnd(),
        ]
        if (provider) {
            extensions.push(yCollab(provider.text, provider.awareness))
        }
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
    }, [language, provider])

    return (
        <CodeMirror
            ref={editorRef}
            theme={editorThemes[theme]}
            onChange={onCodeChange}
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
