import { getApiBaseUrl } from "@/config/env"
import axios, { AxiosError, InternalAxiosRequestConfig } from "axios"

const API_BASE_URL = getApiBaseUrl()

let inMemoryAccessToken: string | null = null
let inMemoryCsrfToken: string | null = null
let onTokenRefreshed: ((token: string | null) => void) | null = null

export function setApiAccessToken(token: string | null) {
    inMemoryAccessToken = token
    onTokenRefreshed?.(token)
}

export function getApiAccessToken(): string | null {
    return inMemoryAccessToken
}

export function setApiCsrfToken(token: string | null) {
    inMemoryCsrfToken = token
}

export function registerTokenRefreshListener(cb: (token: string | null) => void) {
    onTokenRefreshed = cb
}

function readCookie(name: string): string | null {
    const prefix = `${name}=`
    const parts = document.cookie.split(";")
    for (const raw of parts) {
        const trimmed = raw.trim()
        if (trimmed.startsWith(prefix)) {
            try {
                return decodeURIComponent(trimmed.slice(prefix.length))
            } catch {
                return trimmed.slice(prefix.length)
            }
        }
    }
    return null
}

const backendApi = axios.create({
    baseURL: API_BASE_URL,
    withCredentials: true,
    timeout: 15000,
    headers: {
        "Content-Type": "application/json",
    },
})

backendApi.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    if (inMemoryAccessToken) {
        config.headers.Authorization = `Bearer ${inMemoryAccessToken}`
    }
    const csrf = readCookie("ox_csrf_token") || inMemoryCsrfToken
    if (csrf && config.method && !["get", "head", "options"].includes(config.method.toLowerCase())) {
        config.headers["X-CSRF-Token"] = csrf
    }
    return config
})

let refreshPromise: Promise<string | null> | null = null

backendApi.interceptors.response.use(
    (response) => response,
    async (error: AxiosError) => {
        const original = error.config as
            | (InternalAxiosRequestConfig & { _retry?: boolean })
            | undefined

        if (
            error.response?.status === 401 &&
            original &&
            !original._retry &&
            !original.url?.includes("/auth/login") &&
            !original.url?.includes("/auth/register") &&
            !original.url?.includes("/auth/refresh")
        ) {
            original._retry = true
            try {
                if (!refreshPromise) {
                    refreshPromise = backendApi
                        .post<{ accessToken: string; csrfToken?: string }>("/auth/refresh")
                        .then((res) => {
                            if (res.data.csrfToken) {
                                setApiCsrfToken(res.data.csrfToken)
                            }
                            setApiAccessToken(res.data.accessToken)
                            return res.data.accessToken
                        })
                        .catch(() => {
                            setApiAccessToken(null)
                            return null
                        })
                        .finally(() => {
                            refreshPromise = null
                        })
                }
                const newToken = await refreshPromise
                if (newToken) {
                    original.headers.Authorization = `Bearer ${newToken}`
                    return backendApi(original)
                }
            } catch {
                // Fall through to reject
            }
        }
        return Promise.reject(error)
    },
)

export default backendApi
