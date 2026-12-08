import { getRtcIceServers } from "@/config/env"
import { useAppContext } from "@/context/AppContext"
import { useChatRoom } from "@/context/ChatContext"
import { useSocket } from "@/context/SocketContext"
import { useViews } from "@/context/ViewContext"
import { SocketEvent } from "@/types/socket"
import { VIEWS } from "@/types/view"
import { useCallback, useEffect, useRef, useState } from "react"
import Avatar from "react-avatar"
import toast from "react-hot-toast"
import {
    LuMessageSquare,
    LuMic,
    LuMicOff,
    LuUsers,
    LuVideo,
    LuVideoOff,
    LuX,
} from "react-icons/lu"

interface PeerTile {
    socketId: string
    username: string
    stream: MediaStream | null
    micEnabled: boolean
    cameraEnabled: boolean
}

interface VideoMeetWidgetProps {
    isOpen: boolean
    onClose: () => void
}

const RTC_CONFIG: RTCConfiguration = {
    iceServers: getRtcIceServers(),
}

function StreamVideo({
    stream,
    muted = false,
}: {
    stream: MediaStream
    muted?: boolean
}) {
    const videoRef = useRef<HTMLVideoElement | null>(null)

    useEffect(() => {
        if (videoRef.current) {
            videoRef.current.srcObject = stream
        }
    }, [stream])

    return (
        <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={muted}
            className="h-full w-full object-cover"
        />
    )
}

function VideoMeetWidget({ isOpen, onClose }: VideoMeetWidgetProps) {
    const { currentUser, users } = useAppContext()
    const { isNewMessage } = useChatRoom()
    const { setActiveView, setIsSidebarOpen } = useViews()
    const { socket } = useSocket()

    const [localStream, setLocalStream] = useState<MediaStream | null>(null)
    const [micEnabled, setMicEnabled] = useState<boolean>(true)
    const [cameraEnabled, setCameraEnabled] = useState<boolean>(true)
    const [peers, setPeers] = useState<Record<string, PeerTile>>({})

    const localStreamRef = useRef<MediaStream | null>(null)
    const pcMapRef = useRef<Map<string, RTCPeerConnection>>(new Map())
    const micRef = useRef(micEnabled)
    const camRef = useRef(cameraEnabled)

    useEffect(() => {
        micRef.current = micEnabled
    }, [micEnabled])

    useEffect(() => {
        camRef.current = cameraEnabled
    }, [cameraEnabled])

    const closePeerConnection = useCallback((targetSocketId: string) => {
        const pc = pcMapRef.current.get(targetSocketId)
        if (pc) {
            pc.onicecandidate = null
            pc.ontrack = null
            pc.close()
            pcMapRef.current.delete(targetSocketId)
        }
        setPeers((prev) => {
            if (!prev[targetSocketId]) return prev
            const next = { ...prev }
            delete next[targetSocketId]
            return next
        })
    }, [])

    const createPeerConnection = useCallback(
        (
            targetSocketId: string,
            username: string,
            peerMic = false,
            peerCam = false,
        ): RTCPeerConnection => {
            const existing = pcMapRef.current.get(targetSocketId)
            if (existing) return existing

            const pc = new RTCPeerConnection(RTC_CONFIG)
            pcMapRef.current.set(targetSocketId, pc)

            setPeers((prev) => ({
                ...prev,
                [targetSocketId]: {
                    socketId: targetSocketId,
                    username,
                    stream: prev[targetSocketId]?.stream || null,
                    micEnabled: peerMic,
                    cameraEnabled: peerCam,
                },
            }))

            if (localStreamRef.current) {
                for (const track of localStreamRef.current.getTracks()) {
                    pc.addTrack(track, localStreamRef.current)
                }
            }

            pc.onicecandidate = (event) => {
                if (event.candidate) {
                    socket.emit(SocketEvent.VIDEO_ICE_CANDIDATE, {
                        targetSocketId,
                        candidate: event.candidate,
                    })
                }
            }

            pc.ontrack = (event) => {
                const remoteStream = event.streams[0]
                if (!remoteStream) return
                setPeers((prev) => ({
                    ...prev,
                    [targetSocketId]: {
                        socketId: targetSocketId,
                        username: prev[targetSocketId]?.username || username,
                        stream: remoteStream,
                        micEnabled: prev[targetSocketId]?.micEnabled ?? peerMic,
                        cameraEnabled:
                            prev[targetSocketId]?.cameraEnabled ?? peerCam,
                    },
                }))
            }

            pc.onconnectionstatechange = () => {
                if (
                    pc.connectionState === "failed" ||
                    pc.connectionState === "closed"
                ) {
                    closePeerConnection(targetSocketId)
                }
            }

            return pc
        },
        [closePeerConnection, socket],
    )

    useEffect(() => {
        if (!isOpen) return

        let cancelled = false

        const startMeet = async () => {
            let stream: MediaStream | null = null
            if (navigator.mediaDevices?.getUserMedia) {
                try {
                    stream = await navigator.mediaDevices.getUserMedia({
                        video: true,
                        audio: true,
                    })
                    if (cancelled) {
                        stream.getTracks().forEach((t) => t.stop())
                        return
                    }
                    localStreamRef.current = stream
                    setLocalStream(stream)
                    setMicEnabled(true)
                    setCameraEnabled(true)
                } catch {
                    setMicEnabled(false)
                    setCameraEnabled(false)
                    toast("Camera/mic unavailable — joined meet in listen mode", {
                        icon: "🎥",
                    })
                }
            } else {
                setMicEnabled(false)
                setCameraEnabled(false)
                toast(
                    "Camera/mic requires HTTPS or localhost — joined in listen mode",
                    { icon: "🎥" },
                )
            }

            socket.emit(SocketEvent.VIDEO_JOIN, {
                micEnabled: Boolean(stream),
                cameraEnabled: Boolean(stream),
            })
        }

        const handleVideoJoin = async ({
            socketId,
            username,
            micEnabled: peerMic,
            cameraEnabled: peerCam,
        }: {
            socketId: string
            username: string
            micEnabled?: boolean
            cameraEnabled?: boolean
        }) => {
            if (socketId === socket.id) return
            const pc = createPeerConnection(
                socketId,
                username,
                Boolean(peerMic),
                Boolean(peerCam),
            )
            try {
                const offer = await pc.createOffer({
                    offerToReceiveAudio: true,
                    offerToReceiveVideo: true,
                })
                await pc.setLocalDescription(offer)
                socket.emit(SocketEvent.VIDEO_OFFER, {
                    targetSocketId: socketId,
                    sdp: offer,
                    micEnabled: micRef.current,
                    cameraEnabled: camRef.current,
                })
            } catch (err) {
                console.error("Failed to create WebRTC offer:", err)
            }
        }

        const handleVideoOffer = async ({
            fromSocketId,
            username,
            sdp,
            micEnabled: peerMic,
            cameraEnabled: peerCam,
        }: {
            fromSocketId: string
            username: string
            sdp: RTCSessionDescriptionInit
            micEnabled?: boolean
            cameraEnabled?: boolean
        }) => {
            const pc = createPeerConnection(
                fromSocketId,
                username,
                Boolean(peerMic),
                Boolean(peerCam),
            )
            try {
                await pc.setRemoteDescription(new RTCSessionDescription(sdp))
                const answer = await pc.createAnswer()
                await pc.setLocalDescription(answer)
                socket.emit(SocketEvent.VIDEO_ANSWER, {
                    targetSocketId: fromSocketId,
                    sdp: answer,
                })
            } catch (err) {
                console.error("Failed to handle WebRTC offer:", err)
            }
        }

        const handleVideoAnswer = async ({
            fromSocketId,
            sdp,
        }: {
            fromSocketId: string
            sdp: RTCSessionDescriptionInit
        }) => {
            const pc = pcMapRef.current.get(fromSocketId)
            if (!pc) return
            try {
                await pc.setRemoteDescription(new RTCSessionDescription(sdp))
            } catch (err) {
                console.error("Failed to handle WebRTC answer:", err)
            }
        }

        const handleIceCandidate = async ({
            fromSocketId,
            candidate,
        }: {
            fromSocketId: string
            candidate: RTCIceCandidateInit
        }) => {
            const pc = pcMapRef.current.get(fromSocketId)
            if (!pc) return
            try {
                await pc.addIceCandidate(new RTCIceCandidate(candidate))
            } catch {
                // Ignore late ICE candidates
            }
        }

        const handleVideoMediaState = ({
            socketId,
            micEnabled: peerMic,
            cameraEnabled: peerCam,
        }: {
            socketId: string
            micEnabled: boolean
            cameraEnabled: boolean
        }) => {
            setPeers((prev) => {
                if (!prev[socketId]) return prev
                return {
                    ...prev,
                    [socketId]: {
                        ...prev[socketId],
                        micEnabled: peerMic,
                        cameraEnabled: peerCam,
                    },
                }
            })
        }

        const handleVideoLeave = ({ socketId }: { socketId: string }) => {
            closePeerConnection(socketId)
        }

        socket.on(SocketEvent.VIDEO_JOIN, handleVideoJoin)
        socket.on(SocketEvent.VIDEO_OFFER, handleVideoOffer)
        socket.on(SocketEvent.VIDEO_ANSWER, handleVideoAnswer)
        socket.on(SocketEvent.VIDEO_ICE_CANDIDATE, handleIceCandidate)
        socket.on(SocketEvent.VIDEO_MEDIA_STATE, handleVideoMediaState)
        socket.on(SocketEvent.VIDEO_LEAVE, handleVideoLeave)

        startMeet()

        return () => {
            cancelled = true
            socket.emit(SocketEvent.VIDEO_LEAVE)
            socket.off(SocketEvent.VIDEO_JOIN, handleVideoJoin)
            socket.off(SocketEvent.VIDEO_OFFER, handleVideoOffer)
            socket.off(SocketEvent.VIDEO_ANSWER, handleVideoAnswer)
            socket.off(SocketEvent.VIDEO_ICE_CANDIDATE, handleIceCandidate)
            socket.off(SocketEvent.VIDEO_MEDIA_STATE, handleVideoMediaState)
            socket.off(SocketEvent.VIDEO_LEAVE, handleVideoLeave)

            for (const sid of Array.from(pcMapRef.current.keys())) {
                closePeerConnection(sid)
            }
            if (localStreamRef.current) {
                localStreamRef.current.getTracks().forEach((t) => t.stop())
                localStreamRef.current = null
            }
            setLocalStream(null)
            setPeers({})
        }
    }, [closePeerConnection, createPeerConnection, isOpen, socket])

    if (!isOpen) return null

    const toggleMic = () => {
        const next = !micEnabled
        if (localStreamRef.current) {
            localStreamRef.current
                .getAudioTracks()
                .forEach((t) => (t.enabled = next))
        }
        setMicEnabled(next)
        socket.emit(SocketEvent.VIDEO_MEDIA_STATE, {
            micEnabled: next,
            cameraEnabled,
        })
    }

    const toggleCamera = () => {
        const next = !cameraEnabled
        if (localStreamRef.current) {
            localStreamRef.current
                .getVideoTracks()
                .forEach((t) => (t.enabled = next))
        }
        setCameraEnabled(next)
        socket.emit(SocketEvent.VIDEO_MEDIA_STATE, {
            micEnabled,
            cameraEnabled: next,
        })
    }

    const peerList = Object.values(peers)

    return (
        <div className="fixed right-4 top-14 z-40 w-[330px] overflow-hidden rounded-xl border border-slate-700/90 bg-[#1a1d24]/95 text-white shadow-2xl backdrop-blur sm:w-[370px]">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
                <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-emerald-400" />
                    <span className="text-xs font-semibold">Video chat</span>
                    <span className="rounded bg-darkHover px-1.5 py-0.5 text-[10px] text-slate-300">
                        {1 + peerList.length} in meet
                    </span>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    title="Leave Video Chat"
                    className="rounded p-1 text-slate-400 hover:bg-darkHover hover:text-white"
                >
                    <LuX size={15} />
                </button>
            </div>

            {/* Video Tiles */}
            <div className="grid max-h-56 grid-cols-2 gap-2 overflow-y-auto p-3">
                {/* Local user tile */}
                <div className="relative aspect-video overflow-hidden rounded-lg border border-teal-500/60 bg-[#232730]">
                    {localStream && cameraEnabled ? (
                        <StreamVideo stream={localStream} muted />
                    ) : (
                        <div className="flex h-full w-full items-center justify-center">
                            <Avatar
                                name={currentUser.username || "You"}
                                size="44"
                                round="9999px"
                            />
                        </div>
                    )}
                    <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-2 py-1 text-[11px]">
                        <span className="truncate font-medium">
                            {currentUser.username || "You"}
                        </span>
                        {micEnabled ? (
                            <LuMic size={12} className="text-emerald-400" />
                        ) : (
                            <LuMicOff size={12} className="text-red-400" />
                        )}
                    </div>
                </div>

                {/* Remote peer tiles */}
                {peerList.map((peer) => (
                    <div
                        key={peer.socketId}
                        className="relative aspect-video overflow-hidden rounded-lg border border-slate-700 bg-[#232730]"
                    >
                        {peer.stream && peer.cameraEnabled ? (
                            <StreamVideo stream={peer.stream} />
                        ) : (
                            <div className="flex h-full w-full items-center justify-center">
                                <Avatar
                                    name={peer.username}
                                    size="44"
                                    round="9999px"
                                />
                            </div>
                        )}
                        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-2 py-1 text-[11px]">
                            <span className="truncate font-medium">
                                {peer.username}
                            </span>
                            {peer.micEnabled ? (
                                <LuMic size={12} className="text-emerald-400" />
                            ) : (
                                <LuMicOff size={12} className="text-red-400" />
                            )}
                        </div>
                    </div>
                ))}
            </div>

            {/* Bottom Controls matching reference */}
            <div className="grid grid-cols-4 border-t border-slate-800 bg-[#15181e] py-2 text-[11px] text-slate-300">
                <button
                    type="button"
                    onClick={toggleMic}
                    className="flex flex-col items-center gap-1 hover:text-white"
                >
                    <span
                        className={`rounded-full p-1.5 ${
                            micEnabled
                                ? "bg-darkHover text-white"
                                : "bg-red-500/20 text-red-400"
                        }`}
                    >
                        {micEnabled ? (
                            <LuMic size={15} />
                        ) : (
                            <LuMicOff size={15} />
                        )}
                    </span>
                    <span>{micEnabled ? "Mute" : "Unmute"}</span>
                </button>

                <button
                    type="button"
                    onClick={toggleCamera}
                    className="flex flex-col items-center gap-1 hover:text-white"
                >
                    <span
                        className={`rounded-full p-1.5 ${
                            cameraEnabled
                                ? "bg-darkHover text-white"
                                : "bg-red-500/20 text-red-400"
                        }`}
                    >
                        {cameraEnabled ? (
                            <LuVideo size={15} />
                        ) : (
                            <LuVideoOff size={15} />
                        )}
                    </span>
                    <span>Camera</span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        setActiveView(VIEWS.CHATS)
                        setIsSidebarOpen(true)
                    }}
                    className="relative flex flex-col items-center gap-1 hover:text-white"
                >
                    <span className="relative rounded-full bg-darkHover p-1.5">
                        <LuMessageSquare size={15} />
                        {isNewMessage && (
                            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-primary" />
                        )}
                    </span>
                    <span>Chat</span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        setActiveView(VIEWS.CLIENTS)
                        setIsSidebarOpen(true)
                    }}
                    className="relative flex flex-col items-center gap-1 hover:text-white"
                >
                    <span className="relative rounded-full bg-darkHover p-1.5">
                        <LuUsers size={15} />
                        <span className="absolute -right-1.5 -top-1 rounded-full bg-purple-500 px-1 text-[9px] font-bold text-white">
                            {users.length}
                        </span>
                    </span>
                    <span>Participants</span>
                </button>
            </div>
        </div>
    )
}

export default VideoMeetWidget
