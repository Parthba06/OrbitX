import { useAppContext } from "@/context/AppContext"
import { useSocket } from "@/context/SocketContext"
import useWindowDimensions from "@/hooks/useWindowDimensions"
import { DrawingData } from "@/types/app"
import { SocketEvent } from "@/types/socket"
import { useCallback, useEffect, useRef } from "react"
import { HistoryEntry, RecordsDiff, TLRecord, Tldraw, useEditor } from "tldraw"

function DrawingEditor() {
    const { isMobile } = useWindowDimensions()

    return (
        <Tldraw
            inferDarkMode
            forceMobile={isMobile}
            defaultName="Editor"
            className="z-0"
        >
            <ReachEditor />
        </Tldraw>
    )
}

function ReachEditor() {
    const editor = useEditor()
    const { drawingData, setDrawingData } = useAppContext()
    const { socket } = useSocket()
    const lastLocalSnapshotRef = useRef<DrawingData>(null)

    const handleChangeEvent = useCallback(
        (change: HistoryEntry<TLRecord>) => {
            const snapshot = change.changes
            const fullSnapshot = editor.store.getSnapshot()
            lastLocalSnapshotRef.current = fullSnapshot
            // Update the drawing data in the context
            setDrawingData(fullSnapshot)
            // Emit the delta snapshot + full snapshot for server persistence
            socket.emit(SocketEvent.DRAWING_UPDATE, { snapshot, fullSnapshot })
        },
        [editor.store, setDrawingData, socket],
    )

    // Handle drawing updates from other clients
    const handleRemoteDrawing = useCallback(
        ({ snapshot }: { snapshot: RecordsDiff<TLRecord> }) => {
            editor.store.mergeRemoteChanges(() => {
                const { added, updated, removed } = snapshot

                for (const record of Object.values(added)) {
                    editor.store.put([record])
                }
                for (const [, to] of Object.values(updated)) {
                    editor.store.put([to])
                }
                for (const record of Object.values(removed)) {
                    editor.store.remove([record.id])
                }
            })

            const fullSnapshot = editor.store.getSnapshot()
            lastLocalSnapshotRef.current = fullSnapshot
            setDrawingData(fullSnapshot)
        },
        [editor.store, setDrawingData],
    )

    // Load synced drawing data on mount or when remote SYNC_DRAWING updates drawingData
    useEffect(() => {
        if (
            drawingData &&
            drawingData !== lastLocalSnapshotRef.current &&
            Object.keys(drawingData).length > 0
        ) {
            editor.store.loadSnapshot(drawingData)
        }
    }, [drawingData, editor.store])

    useEffect(() => {
        const cleanupFunction = editor.store.listen(handleChangeEvent, {
            source: "user",
            scope: "document",
        })
        // Listen for drawing updates from other clients
        socket.on(SocketEvent.DRAWING_UPDATE, handleRemoteDrawing)

        // Cleanup
        return () => {
            cleanupFunction()
            socket.off(SocketEvent.DRAWING_UPDATE, handleRemoteDrawing)
        }
    }, [editor.store, handleChangeEvent, handleRemoteDrawing, socket])

    return null
}

export default DrawingEditor
