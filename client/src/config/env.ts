function trimTrailingSlash(url: string): string {
    return url.replace(/\/+$/, "")
}

function getDefaultHostOrigin(): string {
    if (typeof window === "undefined") return "http://localhost:3000"
    return `${window.location.protocol}//${window.location.hostname}:3000`
}

export function getSocketUrl(): string {
    const raw =
        import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_BACKEND_URL
    if (raw && raw.trim().length > 0) {
        return trimTrailingSlash(raw.trim())
    }
    return getDefaultHostOrigin()
}

export function getYjsUrl(): string {
    const raw = import.meta.env.VITE_YJS_URL
    if (raw && raw.trim().length > 0) {
        return trimTrailingSlash(raw.trim())
    }
    return getSocketUrl()
}

export function getApiBaseUrl(): string {
    const raw = import.meta.env.VITE_API_URL
    if (raw && raw.trim().length > 0) {
        const cleaned = trimTrailingSlash(raw.trim())
        // Ignore legacy piston-only URL if someone kept /api/v2 or /api/v2/piston
        if (!cleaned.endsWith("/api/v2") && !cleaned.endsWith("/api/v2/piston")) {
            return cleaned.endsWith("/api") ? cleaned : `${cleaned}/api`
        }
    }
    return `${getSocketUrl()}/api`
}

export function getSocketPath(): string {
    return import.meta.env.VITE_SOCKET_PATH || "/socket.io"
}

export function getRtcIceServers(): RTCIceServer[] {
    const servers: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }]
    const turnUrl = import.meta.env.VITE_TURN_URL
    if (turnUrl && turnUrl.trim().length > 0) {
        servers.push({
            urls: turnUrl.trim(),
            username: import.meta.env.VITE_TURN_USERNAME || undefined,
            credential: import.meta.env.VITE_TURN_CREDENTIAL || undefined,
        })
    }
    return servers
}
