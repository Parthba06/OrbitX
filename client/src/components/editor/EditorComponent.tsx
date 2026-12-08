import { useFileSystem } from "@/context/FileContext"
import Editor from "./Editor"
import FileTab from "./FileTab"
import OutputConsolePanel from "./OutputConsolePanel"

function EditorComponent() {
    const { openFiles } = useFileSystem()

    if (openFiles.length <= 0) {
        return (
            <div className="flex h-full w-full flex-col">
                <div className="flex flex-1 items-center justify-center">
                    <h1 className="text-xl text-white">
                        No file is currently open.
                    </h1>
                </div>
                <OutputConsolePanel />
            </div>
        )
    }

    return (
        <main className="flex h-full w-full flex-col overflow-hidden">
            <FileTab />
            <div className="min-h-0 flex-1 overflow-auto">
                <Editor />
            </div>
            <OutputConsolePanel />
        </main>
    )
}

export default EditorComponent
