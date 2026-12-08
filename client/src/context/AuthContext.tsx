import backendApi, {
    registerTokenRefreshListener,
    setApiAccessToken,
    setApiCsrfToken,
} from "@/api/backendApi"
import { AuthUser } from "@/types/room"
import {
    createContext,
    ReactNode,
    useCallback,
    useContext,
    useEffect,
    useState,
} from "react"

interface AuthContextValue {
    user: AuthUser | null
    accessToken: string | null
    isLoading: boolean
    login: (identifier: string, password: string) => Promise<AuthUser>
    register: (username: string, email: string, password: string) => Promise<AuthUser>
    logout: () => Promise<void>
    refreshSession: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
    const ctx = useContext(AuthContext)
    if (!ctx) {
        throw new Error("useAuth must be used within AuthContextProvider")
    }
    return ctx
}

export function AuthContextProvider({ children }: { children: ReactNode }) {
    const [user, setUser] = useState<AuthUser | null>(null)
    const [accessToken, setAccessToken] = useState<string | null>(null)
    const [isLoading, setIsLoading] = useState<boolean>(true)

    useEffect(() => {
        registerTokenRefreshListener((nextToken) => {
            setAccessToken(nextToken)
            if (!nextToken) {
                setUser(null)
            }
        })
    }, [])

    const refreshSession = useCallback(async () => {
        try {
            await backendApi.get("/auth/csrf")
            const res = await backendApi.post<{
                user: AuthUser
                accessToken: string
                csrfToken?: string
            }>("/auth/refresh")
            if (res.data.csrfToken) setApiCsrfToken(res.data.csrfToken)
            setApiAccessToken(res.data.accessToken)
            setAccessToken(res.data.accessToken)
            setUser(res.data.user)
        } catch {
            setApiAccessToken(null)
            setAccessToken(null)
            setUser(null)
        } finally {
            setIsLoading(false)
        }
    }, [])

    useEffect(() => {
        refreshSession()
    }, [refreshSession])

    const login = useCallback(async (identifier: string, password: string) => {
        const res = await backendApi.post<{
            user: AuthUser
            accessToken: string
            csrfToken?: string
        }>("/auth/login", { identifier, password })
        if (res.data.csrfToken) setApiCsrfToken(res.data.csrfToken)
        setApiAccessToken(res.data.accessToken)
        setAccessToken(res.data.accessToken)
        setUser(res.data.user)
        return res.data.user
    }, [])

    const register = useCallback(
        async (username: string, email: string, password: string) => {
            const res = await backendApi.post<{
                user: AuthUser
                accessToken: string
                csrfToken?: string
            }>("/auth/register", { username, email, password })
            if (res.data.csrfToken) setApiCsrfToken(res.data.csrfToken)
            setApiAccessToken(res.data.accessToken)
            setAccessToken(res.data.accessToken)
            setUser(res.data.user)
            return res.data.user
        },
        [],
    )

    const logout = useCallback(async () => {
        try {
            await backendApi.post("/auth/logout")
        } finally {
            setApiAccessToken(null)
            setApiCsrfToken(null)
            setAccessToken(null)
            setUser(null)
        }
    }, [])

    return (
        <AuthContext.Provider
            value={{
                user,
                accessToken,
                isLoading,
                login,
                register,
                logout,
                refreshSession,
            }}
        >
            {children}
        </AuthContext.Provider>
    )
}
