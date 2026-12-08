import {
    FileContent,
    FileContext as FileContextType,
    FileName,
    FileSystemItem,
    Id,
} from "@/types/file"
import { SocketEvent } from "@/types/socket"
import { RemoteUser } from "@/types/user"
import {
    findParentDirectory,
    getFileById,
    initialFileStructure,
    isFileExist,
} from "@/utils/file"
import { saveAs } from "file-saver"
import JSZip from "jszip"
import {
    ReactNode,
    createContext,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
} from "react"
import { toast } from "react-hot-toast"
import { v4 as uuidv4 } from "uuid"
import { useAppContext } from "./AppContext"
import { useSocket } from "./SocketContext"
import { replaceYjsText } from "@/services/yjsSocketProvider"

const FileContext = createContext<FileContextType | null>(null)

export const useFileSystem = (): FileContextType => {
    const context = useContext(FileContext)
    if (!context) {
        throw new Error("useFileSystem must be used within FileContextProvider")
    }
    return context
}

function FileContextProvider({ children }: { children: ReactNode }) {
    const { socket } = useSocket()
    const { setUsers, drawingData, currentRoom } = useAppContext()

    const [fileStructure, setFileStructure] =
        useState<FileSystemItem>(initialFileStructure)
    const initialOpenFiles = fileStructure.children
        ? fileStructure.children
        : []
    const [openFiles, setOpenFiles] =
        useState<FileSystemItem[]>(initialOpenFiles)
    const [activeFile, setActiveFile] = useState<FileSystemItem | null>(
        openFiles[0] || null,
    )

    const fileStructureRef = useRef<FileSystemItem>(fileStructure)
    const openFilesRef = useRef<FileSystemItem[]>(openFiles)
    const activeFileRef = useRef<FileSystemItem | null>(activeFile)
    const drawingDataRef = useRef(drawingData)

    useEffect(() => {
        fileStructureRef.current = fileStructure
    }, [fileStructure])

    useEffect(() => {
        openFilesRef.current = openFiles
    }, [openFiles])

    useEffect(() => {
        activeFileRef.current = activeFile
    }, [activeFile])

    useEffect(() => {
        drawingDataRef.current = drawingData
    }, [drawingData])

    useEffect(() => {
        if (!currentRoom?.roomCode) return
        try {
            sessionStorage.setItem(
                `orbitx:tabs:${currentRoom.roomCode}`,
                JSON.stringify({
                    openIds: openFiles.map((f) => f.id),
                    activeId: activeFile?.id || null,
                }),
            )
        } catch {
            // Ignore sessionStorage quota errors
        }
    }, [activeFile?.id, currentRoom?.roomCode, openFiles])

    // Function to toggle the isOpen property of a directory (Directory Open/Close)
    const toggleDirectory = (dirId: Id) => {
        const toggleDir = (directory: FileSystemItem): FileSystemItem => {
            if (directory.id === dirId) {
                return {
                    ...directory,
                    isOpen: !directory.isOpen,
                }
            } else if (directory.children) {
                return {
                    ...directory,
                    children: directory.children.map(toggleDir),
                }
            } else {
                return directory
            }
        }

        // Update fileStructure with the opened directory
        setFileStructure((prevFileStructure) => toggleDir(prevFileStructure))
    }

    const collapseDirectories = () => {
        const collapseDir = (directory: FileSystemItem): FileSystemItem => {
            return {
                ...directory,
                isOpen: false,
                children: directory.children?.map(collapseDir),
            }
        }

        setFileStructure((prevFileStructure) => collapseDir(prevFileStructure))
    }

    const createDirectory = useCallback(
        (
            parentDirId: string,
            newDir: string | FileSystemItem,
            sendToSocket: boolean = true,
        ) => {
            let newDirectory: FileSystemItem
            if (typeof newDir === "string") {
                newDirectory = {
                    id: uuidv4(),
                    name: newDir,
                    type: "directory",
                    children: [],
                    isOpen: false,
                }
            } else {
                newDirectory = newDir
            }

            if (!parentDirId) parentDirId = fileStructureRef.current.id

            const addDirectoryToParent = (
                directory: FileSystemItem,
            ): FileSystemItem => {
                if (directory.id === parentDirId) {
                    // Avoid duplicate directory insertion
                    if (
                        directory.children?.some(
                            (child) => child.id === newDirectory.id,
                        )
                    ) {
                        return directory
                    }
                    // If the current directory matches the parent, add new directory to its children
                    return {
                        ...directory,
                        children: [...(directory.children || []), newDirectory],
                    }
                } else if (directory.children) {
                    // If it's not the parent directory, recursively update children
                    return {
                        ...directory,
                        children: directory.children.map(addDirectoryToParent),
                    }
                } else {
                    // Return the directory as is if it has no children
                    return directory
                }
            }

            setFileStructure((prevFileStructure) =>
                addDirectoryToParent(prevFileStructure),
            )

            if (!sendToSocket) return newDirectory.id
            socket.emit(SocketEvent.DIRECTORY_CREATED, {
                parentDirId,
                newDirectory,
            })

            return newDirectory.id
        },
        [socket],
    )

    const updateDirectory = useCallback(
        (
            dirId: string,
            children: FileSystemItem[],
            sendToSocket: boolean = true,
        ) => {
            const targetDirId = dirId || fileStructureRef.current.id

            const updateChildren = (
                directory: FileSystemItem,
            ): FileSystemItem => {
                if (directory.id === targetDirId) {
                    return {
                        ...directory,
                        children,
                    }
                } else if (directory.children) {
                    return {
                        ...directory,
                        children: directory.children.map(updateChildren),
                    }
                } else {
                    return directory
                }
            }

            setFileStructure((prevFileStructure) =>
                updateChildren(prevFileStructure),
            )

            // Close all open files in the directory being updated
            setOpenFiles([])

            // Set the active file to null if it's in the directory being updated
            setActiveFile(null)

            if (targetDirId === fileStructureRef.current.id) {
                toast.dismiss()
                toast.success("Files and folders updated")
            }

            if (!sendToSocket) return
            socket.emit(SocketEvent.DIRECTORY_UPDATED, {
                dirId: targetDirId,
                children,
            })
        },
        [socket],
    )

    const renameDirectory = useCallback(
        (
            dirId: string,
            newDirName: string,
            sendToSocket: boolean = true,
        ): boolean => {
            let nameCollision = false

            const renameInDirectory = (
                directory: FileSystemItem,
            ): FileSystemItem => {
                if (directory.type === "directory" && directory.children) {
                    const containsTarget = directory.children.some(
                        (item) => item.type === "directory" && item.id === dirId,
                    )
                    if (containsTarget) {
                        const isNameTaken = directory.children.some(
                            (item) =>
                                item.type === "directory" &&
                                item.name === newDirName &&
                                item.id !== dirId,
                        )
                        if (isNameTaken) {
                            nameCollision = true
                            return directory
                        }
                    }

                    return {
                        ...directory,
                        children: directory.children.map((item) => {
                            if (item.id === dirId) {
                                return {
                                    ...item,
                                    name: newDirName,
                                }
                            } else if (item.type === "directory") {
                                return renameInDirectory(item)
                            } else {
                                return item
                            }
                        }),
                    }
                } else {
                    return directory
                }
            }

            const updatedFileStructure = renameInDirectory(
                fileStructureRef.current,
            )

            if (nameCollision) {
                return false
            }

            setFileStructure(updatedFileStructure)

            if (!sendToSocket) return true
            socket.emit(SocketEvent.DIRECTORY_RENAMED, {
                dirId,
                newName: newDirName,
            })

            return true
        },
        [socket],
    )

    const deleteDirectory = useCallback(
        (dirId: string, sendToSocket: boolean = true) => {
            const deleteFromDirectory = (
                directory: FileSystemItem,
            ): FileSystemItem | null => {
                if (directory.type === "directory" && directory.id === dirId) {
                    // If the current directory matches the one to delete, return null (remove it)
                    return null
                } else if (directory.children) {
                    // If it's not the directory to delete, recursively update children
                    const updatedChildren = directory.children
                        .map(deleteFromDirectory)
                        .filter((item) => item !== null) as FileSystemItem[]
                    return {
                        ...directory,
                        children: updatedChildren,
                    }
                } else {
                    // Return the directory as is if it has no children
                    return directory
                }
            }

            setFileStructure(
                (prevFileStructure) => deleteFromDirectory(prevFileStructure)!,
            )

            if (!sendToSocket) return
            socket.emit(SocketEvent.DIRECTORY_DELETED, { dirId })
        },
        [socket],
    )

    const openFile = (fileId: Id) => {
        const file = getFileById(fileStructure, fileId)

        if (file) {
            updateFileContent(activeFile?.id || "", activeFile?.content || "") // Save the content of the previously active file

            // Add the file to openFiles if it's not already open
            if (!openFiles.some((file) => file.id === fileId)) {
                setOpenFiles((prevOpenFiles) => [...prevOpenFiles, file])
            }

            // Update content in openFiles
            setOpenFiles((prevOpenFiles) =>
                prevOpenFiles.map((file) => {
                    if (file.id === activeFile?.id) {
                        return {
                            ...file,
                            content: activeFile.content || "",
                        }
                    } else {
                        return file
                    }
                }),
            )

            setActiveFile(file)
        }
    }

    const closeFile = (fileId: Id) => {
        // Set the active file to next file if there is one
        if (fileId === activeFile?.id) {
            // Save the content of the active file before closing
            updateFileContent(activeFile.id, activeFile.content || "")
            const fileIndex = openFiles.findIndex((file) => file.id === fileId)

            if (fileIndex !== -1 && openFiles.length > 1) {
                if (fileIndex > 0) {
                    setActiveFile(openFiles[fileIndex - 1])
                } else {
                    setActiveFile(openFiles[fileIndex + 1])
                }
            } else {
                setActiveFile(null)
            }
        }

        // Remove the file from openFiles
        setOpenFiles((prevOpenFiles) =>
            prevOpenFiles.filter((openFile) => openFile.id !== fileId),
        )
    }

    const createFile = useCallback(
        (
            parentDirId: string,
            file: FileName | FileSystemItem,
            sendToSocket: boolean = true,
        ): Id => {
            // Check if file with same name already exists
            let num = 1
            const currentStructure = fileStructureRef.current
            const targetParentDirId = parentDirId || currentStructure.id

            const parentDir = findParentDirectory(
                currentStructure,
                targetParentDirId,
            )
            if (!parentDir) throw new Error("Parent directory not found")

            let newFile: FileSystemItem

            if (typeof file === "string") {
                let name = file
                const dotIndex = file.lastIndexOf(".")
                const baseName = dotIndex > 0 ? file.slice(0, dotIndex) : file
                const extension = dotIndex > 0 ? file.slice(dotIndex) : ""
                let fileExists = isFileExist(parentDir, name)
                while (fileExists) {
                    name = `${baseName}(${num})${extension}`
                    fileExists = isFileExist(parentDir, name)
                    num++
                }

                newFile = {
                    id: uuidv4(),
                    name,
                    type: "file",
                    content: "",
                }
            } else {
                newFile = file
            }

            const updateDirectory = (
                directory: FileSystemItem,
            ): FileSystemItem => {
                if (directory.id === parentDir.id) {
                    if (
                        directory.children?.some(
                            (child) => child.id === newFile.id,
                        )
                    ) {
                        return directory
                    }
                    // If directory matches parentDir, return updated directory with new file
                    return {
                        ...directory,
                        children: [...(directory.children || []), newFile],
                        isOpen: true,
                    }
                } else if (directory.children) {
                    // If directory has children, recursively update each child
                    return {
                        ...directory,
                        children: directory.children.map(updateDirectory),
                    }
                } else {
                    // Otherwise, return unchanged directory
                    return directory
                }
            }

            // Update fileStructure with the updated parentDir
            setFileStructure((prevFileStructure) =>
                updateDirectory(prevFileStructure),
            )

            // Add the new file to openFiles if not already present
            setOpenFiles((prevOpenFiles) =>
                prevOpenFiles.some((f) => f.id === newFile.id)
                    ? prevOpenFiles
                    : [...prevOpenFiles, newFile],
            )

            // Set the new file as active file when created locally or no active file exists
            if (sendToSocket || !activeFileRef.current) {
                setActiveFile(newFile)
            }

            if (!sendToSocket) return newFile.id
            socket.emit(SocketEvent.FILE_CREATED, {
                parentDirId: targetParentDirId,
                newFile,
            })

            return newFile.id
        },
        [socket],
    )

    const updateFileContent = useCallback(
        (fileId: string, newContent: string) => {
            if (!fileId) return
            replaceYjsText(fileId, newContent)

            // Recursive function to find and update the file
            const updateFile = (directory: FileSystemItem): FileSystemItem => {
                if (directory.type === "file" && directory.id === fileId) {
                    // If the current item is the file to update, return updated file
                    return {
                        ...directory,
                        content: newContent,
                    }
                } else if (directory.children) {
                    // If the current item is a directory, recursively update children
                    return {
                        ...directory,
                        children: directory.children.map(updateFile),
                    }
                } else {
                    // Otherwise, return the directory unchanged
                    return directory
                }
            }

            // Update fileStructure with the updated file content
            setFileStructure((prevFileStructure) =>
                updateFile(prevFileStructure),
            )

            // Update openFiles if the file is open
            setOpenFiles((prevOpenFiles) =>
                prevOpenFiles.map((file) => {
                    if (file.id === fileId) {
                        return {
                            ...file,
                            content: newContent,
                        }
                    } else {
                        return file
                    }
                }),
            )
        },
        [],
    )

    const renameFile = useCallback(
        (
            fileId: string,
            newName: string,
            sendToSocket: boolean = true,
        ): boolean => {
            let nameCollision = false

            const renameInDirectory = (
                directory: FileSystemItem,
            ): FileSystemItem => {
                if (directory.type === "directory" && directory.children) {
                    const containsTarget = directory.children.some(
                        (item) => item.type === "file" && item.id === fileId,
                    )
                    if (containsTarget) {
                        const isNameTaken = directory.children.some(
                            (item) =>
                                item.type === "file" &&
                                item.name === newName &&
                                item.id !== fileId,
                        )
                        if (isNameTaken) {
                            nameCollision = true
                            return directory
                        }
                    }

                    return {
                        ...directory,
                        children: directory.children.map((item) => {
                            if (item.type === "file" && item.id === fileId) {
                                return {
                                    ...item,
                                    name: newName,
                                }
                            } else if (item.type === "directory") {
                                return renameInDirectory(item)
                            } else {
                                return item
                            }
                        }),
                    }
                } else {
                    return directory
                }
            }

            const updatedStructure = renameInDirectory(fileStructureRef.current)
            if (nameCollision) {
                return false
            }

            setFileStructure(updatedStructure)

            // Update Open Files
            setOpenFiles((prevOpenFiles) =>
                prevOpenFiles.map((file) => {
                    if (file.id === fileId) {
                        return {
                            ...file,
                            name: newName,
                        }
                    } else {
                        return file
                    }
                }),
            )

            // Update Active File
            setActiveFile((prevActiveFile) => {
                if (prevActiveFile && prevActiveFile.id === fileId) {
                    return {
                        ...prevActiveFile,
                        name: newName,
                    }
                }
                return prevActiveFile
            })

            if (!sendToSocket) return true
            socket.emit(SocketEvent.FILE_RENAMED, {
                fileId,
                newName,
            })

            return true
        },
        [socket],
    )

    const deleteFile = useCallback(
        (fileId: string, sendToSocket: boolean = true) => {
            // Recursive function to find and delete the file in nested directories
            const deleteFileFromDirectory = (
                directory: FileSystemItem,
            ): FileSystemItem => {
                if (directory.type === "directory" && directory.children) {
                    const updatedChildren = directory.children
                        .map((child) => {
                            // Recursively process directories
                            if (child.type === "directory") {
                                return deleteFileFromDirectory(child)
                            }
                            // Filter out the file with matching id
                            if (child.id !== fileId) {
                                return child
                            }
                            return null
                        })
                        .filter((child) => child !== null)

                    // Return updated directory with filtered children
                    return {
                        ...directory,
                        children: updatedChildren as FileSystemItem[],
                    }
                } else {
                    // If it's not a directory or doesn't have children, return as is
                    return directory
                }
            }

            // Update fileStructure with the updated directory structure
            setFileStructure((prevFileStructure) =>
                deleteFileFromDirectory(prevFileStructure),
            )

            const remainingOpenFiles = openFilesRef.current.filter(
                (file) => file.id !== fileId,
            )

            // Remove the file from openFiles
            setOpenFiles(remainingOpenFiles)

            // Update activeFile if it's the file being deleted
            setActiveFile((prevActiveFile) => {
                if (prevActiveFile?.id !== fileId) return prevActiveFile
                return remainingOpenFiles.length > 0
                    ? remainingOpenFiles[0]
                    : null
            })

            if (sendToSocket) {
                toast.success("File deleted successfully")
            }

            if (!sendToSocket) return
            socket.emit(SocketEvent.FILE_DELETED, { fileId })
        },
        [socket],
    )

    const downloadFilesAndFolders = () => {
        const zip = new JSZip()

        const downloadRecursive = (
            item: FileSystemItem,
            parentPath: string = "",
        ) => {
            const currentPath =
                parentPath + item.name + (item.type === "directory" ? "/" : "")

            if (item.type === "file") {
                zip.file(currentPath, item.content || "") // Add file to zip
            } else if (item.type === "directory" && item.children) {
                for (const child of item.children) {
                    downloadRecursive(child, currentPath) // Recursively process children
                }
            }
        }

        // Start downloading from the children of the root directory
        if (fileStructure.type === "directory" && fileStructure.children) {
            for (const child of fileStructure.children) {
                downloadRecursive(child)
            }
        }

        // Generate and save zip file
        zip.generateAsync({ type: "blob" }).then((content) => {
            saveAs(content, "download.zip")
        })
    }

    const resetFileSystem = useCallback(() => {
        setFileStructure(initialFileStructure)
        const defaultOpenFiles = initialFileStructure.children
            ? initialFileStructure.children
            : []
        setOpenFiles(defaultOpenFiles)
        setActiveFile(defaultOpenFiles[0] || null)
    }, [])

    const handleUserJoined = useCallback(
        ({ user }: { user?: RemoteUser }) => {
            if (!user) return
            setUsers((prev) =>
                prev.some((u) => u.socketId === user.socketId)
                    ? prev
                    : [...prev, user],
            )
        },
        [setUsers],
    )

    const handleRoomStateSync = useCallback(
        ({
            room,
            fileStructure: syncedStructure,
        }: {
            room?: { roomCode?: string }
            fileStructure?: FileSystemItem
        }) => {
            if (!syncedStructure) return
            setFileStructure(syncedStructure)
            const collectFiles = (item: FileSystemItem): FileSystemItem[] => {
                if (item.type === "file") return [item]
                return (item.children || []).flatMap(collectFiles)
            }
            const files = collectFiles(syncedStructure)
            let restoredOpen: FileSystemItem[] = []
            let restoredActive: FileSystemItem | null = null

            if (room?.roomCode) {
                try {
                    const raw = sessionStorage.getItem(
                        `orbitx:tabs:${room.roomCode}`,
                    )
                    if (raw) {
                        const parsed = JSON.parse(raw) as {
                            openIds?: string[]
                            activeId?: string | null
                        }
                        if (Array.isArray(parsed.openIds)) {
                            restoredOpen = parsed.openIds
                                .map((id) => files.find((f) => f.id === id))
                                .filter((f): f is FileSystemItem => Boolean(f))
                        }
                        if (parsed.activeId) {
                            restoredActive =
                                files.find((f) => f.id === parsed.activeId) ||
                                null
                        }
                    }
                } catch {
                    // Ignore invalid sessionStorage data
                }
            }

            const finalOpen =
                restoredOpen.length > 0 ? restoredOpen : files.slice(0, 1)
            const finalActive = restoredActive || finalOpen[0] || null
            setOpenFiles(finalOpen)
            setActiveFile(finalActive)
            toast.dismiss()
        },
        [],
    )

    const handleFileStructureSync = useCallback(
        ({
            fileStructure,
            openFiles,
            activeFile,
        }: {
            fileStructure: FileSystemItem
            openFiles: FileSystemItem[]
            activeFile: FileSystemItem | null
        }) => {
            setFileStructure(fileStructure)
            setOpenFiles(openFiles)
            setActiveFile(activeFile)
            toast.dismiss()
        },
        [],
    )

    const handleDirCreated = useCallback(
        ({
            parentDirId,
            newDirectory,
        }: {
            parentDirId: Id
            newDirectory: FileSystemItem
        }) => {
            createDirectory(parentDirId, newDirectory, false)
        },
        [createDirectory],
    )

    const handleDirUpdated = useCallback(
        ({ dirId, children }: { dirId: Id; children: FileSystemItem[] }) => {
            updateDirectory(dirId, children, false)
        },
        [updateDirectory],
    )

    const handleDirRenamed = useCallback(
        ({ dirId, newName }: { dirId: Id; newName: FileName }) => {
            renameDirectory(dirId, newName, false)
        },
        [renameDirectory],
    )

    const handleDirDeleted = useCallback(
        ({ dirId }: { dirId: Id }) => {
            deleteDirectory(dirId, false)
        },
        [deleteDirectory],
    )

    const handleFileCreated = useCallback(
        ({
            parentDirId,
            newFile,
        }: {
            parentDirId: Id
            newFile: FileSystemItem
        }) => {
            createFile(parentDirId, newFile, false)
        },
        [createFile],
    )

    const handleFileUpdated = useCallback(
        ({ fileId, newContent }: { fileId: Id; newContent: FileContent }) => {
            updateFileContent(fileId, newContent)
            // Update the content of the active file if it's the same file
            setActiveFile((prevActiveFile) =>
                prevActiveFile?.id === fileId
                    ? { ...prevActiveFile, content: newContent }
                    : prevActiveFile,
            )
        },
        [updateFileContent],
    )

    const handleFileRenamed = useCallback(
        ({ fileId, newName }: { fileId: string; newName: FileName }) => {
            renameFile(fileId, newName, false)
        },
        [renameFile],
    )

    const handleFileDeleted = useCallback(
        ({ fileId }: { fileId: Id }) => {
            deleteFile(fileId, false)
        },
        [deleteFile],
    )

    useEffect(() => {
        socket.on(SocketEvent.ROOM_STATE_SYNC, handleRoomStateSync)
        socket.on(SocketEvent.SYNC_FILE_STRUCTURE, handleFileStructureSync)
        socket.on(SocketEvent.USER_JOINED, handleUserJoined)
        socket.on(SocketEvent.DIRECTORY_CREATED, handleDirCreated)
        socket.on(SocketEvent.DIRECTORY_UPDATED, handleDirUpdated)
        socket.on(SocketEvent.DIRECTORY_RENAMED, handleDirRenamed)
        socket.on(SocketEvent.DIRECTORY_DELETED, handleDirDeleted)
        socket.on(SocketEvent.FILE_CREATED, handleFileCreated)
        socket.on(SocketEvent.FILE_UPDATED, handleFileUpdated)
        socket.on(SocketEvent.FILE_RENAMED, handleFileRenamed)
        socket.on(SocketEvent.FILE_DELETED, handleFileDeleted)

        return () => {
            socket.off(SocketEvent.ROOM_STATE_SYNC, handleRoomStateSync)
            socket.off(SocketEvent.SYNC_FILE_STRUCTURE, handleFileStructureSync)
            socket.off(SocketEvent.USER_JOINED, handleUserJoined)
            socket.off(SocketEvent.DIRECTORY_CREATED, handleDirCreated)
            socket.off(SocketEvent.DIRECTORY_UPDATED, handleDirUpdated)
            socket.off(SocketEvent.DIRECTORY_RENAMED, handleDirRenamed)
            socket.off(SocketEvent.DIRECTORY_DELETED, handleDirDeleted)
            socket.off(SocketEvent.FILE_CREATED, handleFileCreated)
            socket.off(SocketEvent.FILE_UPDATED, handleFileUpdated)
            socket.off(SocketEvent.FILE_RENAMED, handleFileRenamed)
            socket.off(SocketEvent.FILE_DELETED, handleFileDeleted)
        }
    }, [
        handleDirCreated,
        handleDirDeleted,
        handleDirRenamed,
        handleDirUpdated,
        handleFileCreated,
        handleFileDeleted,
        handleFileRenamed,
        handleFileStructureSync,
        handleFileUpdated,
        handleRoomStateSync,
        handleUserJoined,
        socket,
    ])

    return (
        <FileContext.Provider
            value={{
                fileStructure,
                openFiles,
                activeFile,
                setActiveFile,
                closeFile,
                toggleDirectory,
                collapseDirectories,
                createDirectory,
                updateDirectory,
                renameDirectory,
                deleteDirectory,
                openFile,
                createFile,
                updateFileContent,
                renameFile,
                deleteFile,
                downloadFilesAndFolders,
                resetFileSystem,
            }}
        >
            {children}
        </FileContext.Provider>
    )
}

export { FileContextProvider }
export default FileContext
