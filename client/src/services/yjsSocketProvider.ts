import { Socket } from "socket.io-client"
import * as Y from "yjs"
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness"
import { SocketEvent } from "@/types/socket"

const providers = new Map<string, YjsSocketProvider>()

export class YjsSocketProvider {
    readonly doc = new Y.Doc()
    readonly text = this.doc.getText("content")
    readonly awareness: Awareness
    private destroyed = false

    constructor(
        private socket: Socket,
        readonly fileId: string,
        _roomId: string,
        username: string,
        initialContent: string,
    ) {
        this.awareness = new Awareness(this.doc)
        const color = getUserColor(username)
        this.awareness.setLocalState({
            user: { name: username, color, colorLight: `${color}33` },
        })

        this.doc.on("update", this.handleDocumentUpdate)
        this.awareness.on("update", this.handleAwarenessUpdate)
        socket.on(SocketEvent.YJS_SYNC_RESPONSE, this.handleSyncResponse)
        socket.on(SocketEvent.YJS_UPDATE, this.handleRemoteUpdate)
        socket.on(SocketEvent.YJS_AWARENESS_UPDATE, this.handleRemoteAwareness)
        socket.on("connect", this.handleConnect)

        providers.set(fileId, this)
        this.requestSync(initialContent)
    }

    private handleConnect = () => {
        this.requestSync(this.text.toString())
        const update = encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
        this.socket.emit(SocketEvent.YJS_AWARENESS_UPDATE, {
            fileId: this.fileId,
            clientId: this.awareness.clientID,
            update: Array.from(update),
        })
    }

    private requestSync(initialContent: string) {
        this.socket.emit(SocketEvent.YJS_SYNC_REQUEST, {
            fileId: this.fileId,
            initialContent,
        })
    }

    private handleSyncResponse = ({
        fileId,
        state,
    }: {
        fileId: string
        state: number[]
    }) => {
        if (fileId !== this.fileId || this.destroyed) return
        Y.applyUpdate(this.doc, Uint8Array.from(state), "socket-sync")
    }

    private handleDocumentUpdate = (
        update: Uint8Array,
        origin: unknown,
    ) => {
        if (origin === "socket-sync" || origin === "socket-update" || origin === this) return
        this.socket.emit(SocketEvent.YJS_UPDATE, {
            fileId: this.fileId,
            update: Array.from(update),
        })
    }

    private handleRemoteUpdate = ({
        fileId,
        update,
    }: {
        fileId: string
        update: number[]
    }) => {
        if (fileId !== this.fileId || this.destroyed) return
        Y.applyUpdate(this.doc, Uint8Array.from(update), "socket-update")
    }

    private handleAwarenessUpdate = (
        _change: unknown,
        origin: unknown,
    ) => {
        if (origin === "socket-awareness") return
        const update = encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
        this.socket.emit(SocketEvent.YJS_AWARENESS_UPDATE, {
            fileId: this.fileId,
            clientId: this.awareness.clientID,
            update: Array.from(update),
        })
    }

    private handleRemoteAwareness = ({
        fileId,
        update,
    }: {
        fileId: string
        update: number[]
    }) => {
        if (fileId !== this.fileId || this.destroyed) return
        applyAwarenessUpdate(this.awareness, Uint8Array.from(update), "socket-awareness")
    }

    replaceText(content: string) {
        if (this.text.toString() === content) return
        this.doc.transact(() => {
            this.text.delete(0, this.text.length)
            this.text.insert(0, content)
        }, this)
    }

    destroy() {
        if (this.destroyed) return
        this.destroyed = true
        this.awareness.setLocalState(null)
        const update = encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
        this.socket.emit(SocketEvent.YJS_AWARENESS_UPDATE, {
            fileId: this.fileId,
            clientId: this.awareness.clientID,
            update: Array.from(update),
        })
        this.doc.off("update", this.handleDocumentUpdate)
        this.awareness.off("update", this.handleAwarenessUpdate)
        this.socket.off(SocketEvent.YJS_SYNC_RESPONSE, this.handleSyncResponse)
        this.socket.off(SocketEvent.YJS_UPDATE, this.handleRemoteUpdate)
        this.socket.off(SocketEvent.YJS_AWARENESS_UPDATE, this.handleRemoteAwareness)
        this.socket.off("connect", this.handleConnect)
        providers.delete(this.fileId)
        this.awareness.destroy()
        this.doc.destroy()
    }
}

export function replaceYjsText(fileId: string, content: string) {
    providers.get(fileId)?.replaceText(content)
}

function getUserColor(username: string): string {
    const colors = [
        "#008080", "#0000FF", "#008000", "#800080",
        "#FF4500", "#1E90FF", "#9932CC", "#DC143C",
    ]
    let hash = 0
    for (let i = 0; i < username.length; i++) {
        hash = username.charCodeAt(i) + ((hash << 5) - hash)
    }
    return colors[Math.abs(hash) % colors.length]
}
