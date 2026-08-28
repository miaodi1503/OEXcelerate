import { useEffect, useMemo, useRef, useState } from "react";
import type { HttpAgent } from "@ag-ui/client";
import { createoexcelerateAgent, resolveAguiUrl } from "./agui";
import { fetchAuthState, signIn, signOut } from "./auth";
import { ChatComponent } from "./chat";

type AuthStatus = "loading" | "authenticated" | "unauthenticated" | "disabled";

const MAX_FILES = 10;
const MAX_FILE_SIZE = 25 * 1024 * 1024;

export default function App() {
    const agent: HttpAgent = useMemo(() => createoexcelerateAgent(), []);
    const backendUrl = useMemo(() => resolveAguiUrl(), []);

    const [busy, setBusy] = useState(false);
    const [authStatus, setAuthStatus] = useState<AuthStatus>("loading");
    const [account, setAccount] = useState<string | null>(null);
    const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
    const [containerName, setContainerName] = useState("");
    const [uploading, setUploading] = useState(false);
    const [uploadMessage, setUploadMessage] = useState("");
    const [uploadState, setUploadState] = useState<"idle" | "success" | "error">("idle");
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const [dragActive, setDragActive] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const state = await fetchAuthState();
            if (cancelled) return;
            setAccount(state.name);
            if (!state.enabled) setAuthStatus("disabled");
            else setAuthStatus(state.authenticated ? "authenticated" : "unauthenticated");
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const addFiles = (files: FileList | File[] | null) => {
        if (!files) return;
        const nextFiles = Array.from(files).filter((file) => file.size <= MAX_FILE_SIZE);
        setSelectedFiles((prev) => {
            const merged = [...prev, ...nextFiles].slice(0, MAX_FILES);
            return merged;
        });
        if (nextFiles.length !== Array.from(files).length) {
            setUploadState("error");
            setUploadMessage("One or more files were skipped because they exceeded the 25 MB limit.");
        }
    };

    const handleUpload = async () => {
        if (!selectedFiles.length) {
            setUploadState("error");
            setUploadMessage("Select one or more files to upload.");
            return;
        }

        const formData = new FormData();
        selectedFiles.forEach((file) => formData.append("files", file));
        if (containerName.trim()) formData.append("container", containerName.trim());

        try {
            setUploading(true);
            setUploadState("idle");
            setUploadMessage("");

            const response = await fetch("/upload", {
                method: "POST",
                body: formData,
                credentials: "same-origin",
            });
            const payload = (await response.json().catch(() => ({}))) as { error?: string; uploaded?: Array<{ name: string }> };

            if (!response.ok || payload.error) {
                throw new Error(payload.error ?? "Upload failed.");
            }

            setUploadState("success");
            setUploadMessage(
                `Uploaded ${payload.uploaded?.length ?? selectedFiles.length} file(s) to the ${containerName || "default"} container.`
            );
            setSelectedFiles([]);
        } catch (error) {
            setUploadState("error");
            setUploadMessage(
                error instanceof Error ? error.message : "Upload failed. Check the storage configuration."
            );
        } finally {
            setUploading(false);
        }
    };

    if (authStatus === "loading") {
        return (
            <div className="app">
                <div className="empty">
                    <p>Loading OEXcelerate…</p>
                </div>
            </div>
        );
    }

    if (authStatus === "unauthenticated") {
        return (
            <div className="app">
                <header className="header">
                    <div>
                        <h1>OEXcelerate</h1>
                        <p className="subtitle">Operational excellence document workflow</p>
                    </div>
                </header>
                <div className="empty">
                    <p>Sign in with your organization account to continue.</p>
                    <div className="samples">
                        <button className="sample" onClick={() => signIn()}>
                            Sign in
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="app">
            <header className="header">
                <div>
                    <h1>OEXcelerate</h1>
                    <p className="subtitle">Operational excellence document workflow</p>
                </div>
                <div className="header-status">
                    <span className={`endpoint ${busy ? "busy" : ""}`} title={backendUrl}>
                        {busy ? "streaming…" : "connected"}
                    </span>
                    {authStatus === "authenticated" && (
                        <button
                            className="signout"
                            onClick={() => signOut()}
                            title={account ?? undefined}
                        >
                            Sign out
                        </button>
                    )}
                </div>
            </header>

            <main className="workspace">
                <section className="upload-panel">
                    <div className="section-header">
                        <h2>Reference files</h2>
                        <span>{selectedFiles.length}/{MAX_FILES} files</span>
                    </div>

                    <div
                        className={`dropzone ${dragActive ? "drag-active" : ""}`}
                        onDragOver={(event) => {
                            event.preventDefault();
                            setDragActive(true);
                        }}
                        onDragLeave={() => setDragActive(false)}
                        onDrop={(event) => {
                            event.preventDefault();
                            setDragActive(false);
                            addFiles(event.dataTransfer.files);
                        }}
                        onClick={() => fileInputRef.current?.click()}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                fileInputRef.current?.click();
                            }
                        }}
                    >
                        <input
                            ref={fileInputRef}
                            type="file"
                            multiple
                            hidden
                            onChange={(event) => addFiles(event.target.files)}
                        />
                        <strong>Drag & drop files here</strong>
                        <span>or click to browse</span>
                    </div>

                    <div className="upload-controls">
                        <input
                            type="text"
                            value={containerName}
                            onChange={(event) => setContainerName(event.target.value)}
                            placeholder="Storage container name (optional)"
                            aria-label="Storage container name"
                        />
                        <button
                            type="button"
                            onClick={handleUpload}
                            disabled={uploading || selectedFiles.length === 0}
                        >
                            {uploading ? "Uploading…" : "Upload files"}
                        </button>
                    </div>

                    {selectedFiles.length > 0 && (
                        <ul className="file-list">
                            {selectedFiles.map((file, index) => (
                                <li key={`${file.name}-${index}`}>
                                    <span>{file.name}</span>
                                    <button
                                        type="button"
                                        className="remove-file"
                                        onClick={() =>
                                            setSelectedFiles((prev) => prev.filter((_, i) => i !== index))
                                        }
                                    >
                                        Remove
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    {uploadMessage && (
                        <div className={`upload-status ${uploadState}`}>{uploadMessage}</div>
                    )}
                </section>

                <section className="messages">
                    <ChatComponent agent={agent} apiUrl={backendUrl} onBusyChange={setBusy} />
                </section>
            </main>
        </div>
    );
}
