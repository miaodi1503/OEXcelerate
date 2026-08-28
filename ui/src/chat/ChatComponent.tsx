import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HttpAgent } from "@ag-ui/client";
import "./chat.css";
import { ChatThread } from "./components/ChatThread";
import { ChatStage } from "./components/ChatStage";
import { TeaserList } from "./components/TeaserList";
import { LoadingIndicator } from "./components/LoadingIndicator";
import { VoiceInputButton } from "./components/VoiceInputButton";
import { ChatActionButton } from "./components/ChatActionButton";
import { ChatDebugThoughtProcess } from "./components/ChatDebugThoughtProcess";
import { ProgressPanel, emptyProgressState, type ProgressState } from "./components/ProgressPanel";
import { RawSvg } from "./components/RawSvg";
import { iconSend, iconCancel, iconDelete, iconLogo } from "./icons";
import { globalConfig, teaserListTexts } from "./config";
import { buildAssistantText, getTimestamp } from "./processText";
import type { Citation, ChatThreadEntry, ProgressStatus } from "./types";

interface ChatComponentProps {
    agent: HttpAgent;
    apiUrl: string;
    /** Reports processing state so the host (App) can reflect it in the header. */
    onBusyChange?: (busy: boolean) => void;
}

function sanitizeInput(value: string): string {
    // Strip tags from the user's raw input before it becomes a chat bubble.
    return (value || "").replace(/<[^>]*>/g, "");
}

// Workflow progress markers ride the text stream (see the note on
// `_emit_progress` in agents/workflow.py). Each marker is a JSON payload wrapped
// in these sentinels; we lift them into the progress panel and strip them from
// the rendered answer so the bubble stays clean.
const PROGRESS_OPEN = "\u27e6STEP\u27e7";
const PROGRESS_CLOSE = "\u27e6/STEP\u27e7";
const PROGRESS_BLOCK = /\u27e6STEP\u27e7([\s\S]*?)\u27e6\/STEP\u27e7/g;

interface ProgressMarker {
    step?: string;
    status?: ProgressStatus;
    detail?: string;
}

function extractProgress(raw: string): { cleaned: string; steps: ProgressMarker[] } {
    const steps: ProgressMarker[] = [];
    PROGRESS_BLOCK.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PROGRESS_BLOCK.exec(raw)) !== null) {
        try {
            steps.push(JSON.parse(match[1]) as ProgressMarker);
        } catch {
            // Ignore malformed markers; the answer text is unaffected.
        }
    }
    let cleaned = raw.replace(PROGRESS_BLOCK, "");
    // Drop any trailing, not-yet-closed marker so a half-streamed sentinel never
    // flashes in the answer bubble.
    const danglingOpen = cleaned.lastIndexOf(PROGRESS_OPEN);
    if (danglingOpen !== -1 && cleaned.indexOf(PROGRESS_CLOSE, danglingOpen) === -1) {
        cleaned = cleaned.slice(0, danglingOpen);
    }
    return { cleaned, steps };
}

// React port of `chat-component/src/components/chat-component.ts`. Orchestrates
// the chat surface and streams answers from the AG-UI backend, folding the
// streamed text through `processText` for citations, steps and follow-ups.
export function ChatComponent({ agent, apiUrl, onBusyChange }: ChatComponentProps) {
    const [chatThread, setChatThread] = useState<ChatThreadEntry[]>([]);
    const [input, setInput] = useState("");
    const [isChatStarted, setIsChatStarted] = useState(false);
    const [generatingAnswer, setGeneratingAnswer] = useState(false);
    const [awaitingResponse, setAwaitingResponse] = useState(false);
    const [progress, setProgress] = useState<ProgressState>(emptyProgressState);

    // Aside (thought process / citations) state.
    const [selectedCitation, setSelectedCitation] = useState<Citation | undefined>();
    const [selectedEntryId, setSelectedEntryId] = useState<string | undefined>();
    const [showCitations, setShowCitations] = useState(false);
    const [showThoughtProcess, setShowThoughtProcess] = useState(false);

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const footerRef = useRef<HTMLDivElement>(null);

    // Per-turn mutable state kept in refs so streaming callbacks stay stable.
    const rawRef = useRef("");
    const assistantIdRef = useRef<string>("");
    const startTimeRef = useRef<number>(0);

    const asideOpen = showCitations || showThoughtProcess;
    const selectedEntry = chatThread.find((entry) => entry.id === selectedEntryId);

    useEffect(() => {
        onBusyChange?.(generatingAnswer);
    }, [generatingAnswer, onBusyChange]);

    useEffect(() => {
        footerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, [chatThread]);

    const patchEntry = useCallback((id: string, patch: Partial<ChatThreadEntry>) => {
        setChatThread((prev) => {
            const idx = prev.findIndex((entry) => entry.id === id);
            if (idx === -1) return prev;
            const next = [...prev];
            next[idx] = { ...next[idx], ...patch };
            return next;
        });
    }, []);

    const upsertProgressStep = useCallback(
        (step: string, status: ProgressStatus, detail?: string) => {
            setProgress((prev) => {
                const now = Date.now();
                const times = { ...prev.times };
                const prevStatus = prev.steps[step];
                const isStarting =
                    !prevStatus || (prevStatus === "pending" && status !== "pending");
                const isCompleting =
                    (status === "completed" || status === "failed") && prevStatus !== status;
                if (isStarting && !times[step]) times[step] = { start: now };
                if (isCompleting && times[step]) times[step] = { ...times[step], end: now };
                return {
                    ...prev,
                    active: true,
                    steps: { ...prev.steps, [step]: status },
                    details: detail ? { ...prev.details, [step]: detail } : prev.details,
                    times,
                };
            });
        },
        []
    );

    const renderAssistantFromBuffer = useCallback(() => {
        const id = assistantIdRef.current;
        if (!id) return;
        const { cleaned, steps } = extractProgress(rawRef.current);
        for (const s of steps) {
            if (s.step) upsertProgressStep(s.step, s.status ?? "in-progress", s.detail);
        }
        const { text, citations, followupQuestions } = buildAssistantText(cleaned);
        patchEntry(id, {
            text: [text],
            citations,
            followupQuestions,
        });
    }, [patchEntry, upsertProgressStep]);

    const handleCustomEvent = useCallback(
        (name: string, value: unknown) => {
            const id = assistantIdRef.current;
            const asString = (v: unknown) =>
                typeof v === "string" ? v : JSON.stringify(v, null, 2);
            switch (name) {
                case "thoughts":
                case "telemetry":
                    if (id) patchEntry(id, { thoughts: asString(value) });
                    break;
                case "dataPoints":
                case "data_points":
                    if (id && Array.isArray(value))
                        patchEntry(id, { dataPoints: value as string[] });
                    break;
                case "pdf":
                case "pdfUrl":
                    if (id && typeof value === "string") patchEntry(id, { pdfUrl: value });
                    break;
                case "progress":
                case "step": {
                    const v = (value ?? {}) as {
                        step?: string;
                        status?: ProgressStatus;
                        detail?: string;
                    };
                    if (v.step) upsertProgressStep(v.step, v.status ?? "in-progress", v.detail);
                    break;
                }
                default:
                    break;
            }
        },
        [patchEntry, upsertProgressStep]
    );

    const send = useCallback(
        async (rawText: string) => {
            const question = sanitizeInput(rawText).trim();
            if (!question || generatingAnswer) return;

            setInput("");
            setIsChatStarted(true);
            setGeneratingAnswer(true);
            setAwaitingResponse(true);
            setProgress({ ...emptyProgressState, active: true });

            const userEntry: ChatThreadEntry = {
                id: crypto.randomUUID(),
                text: [{ value: sanitizeInput(question) }],
                isUserMessage: true,
                timestamp: getTimestamp(),
            };
            const assistantId = crypto.randomUUID();
            assistantIdRef.current = assistantId;
            rawRef.current = "";
            startTimeRef.current = Date.now();

            const assistantEntry: ChatThreadEntry = {
                id: assistantId,
                text: [{ value: "" }],
                isUserMessage: false,
                timestamp: getTimestamp(),
            };

            // Keep the agent's own thread in sync so history is sent each run.
            agent.messages = [
                ...agent.messages,
                { id: userEntry.id, role: "user", content: question },
            ];
            setChatThread((prev) => [...prev, userEntry, assistantEntry]);

            try {
                await agent.runAgent(
                    {},
                    {
                        onStepStartedEvent: ({ event }: any) => {
                            if (event?.stepName)
                                upsertProgressStep(event.stepName, "in-progress");
                        },
                        onStepFinishedEvent: ({ event }: any) => {
                            if (event?.stepName)
                                upsertProgressStep(event.stepName, "completed");
                        },
                        onCustomEvent: ({ event }: any) => {
                            if (event?.name) handleCustomEvent(event.name, event.value);
                        },
                        onTextMessageStartEvent: () => {
                            setAwaitingResponse(false);
                        },
                        onTextMessageContentEvent: ({ event }: any) => {
                            rawRef.current += event?.delta ?? "";
                            renderAssistantFromBuffer();
                        },
                        onMessagesSnapshotEvent: ({ event }: any) => {
                            const assistantMessages = (event?.messages ?? []).filter(
                                (m: any) =>
                                    m.role === "assistant" && typeof m.content === "string" && m.content
                            );
                            const last = assistantMessages[assistantMessages.length - 1];
                            if (last) {
                                rawRef.current = last.content;
                                renderAssistantFromBuffer();
                            }
                        },
                        onRunFinishedEvent: ({ event }: any) => {
                            const totalTimeMs = Date.now() - startTimeRef.current;
                            const usage = event?.result?.usage ?? event?.result?.token_usage;
                            const tokenCount =
                                usage?.total_tokens ?? usage?.totalTokens ?? undefined;
                            patchEntry(assistantId, { totalTimeMs, tokenCount });
                        },
                        onRunErrorEvent: ({ event }: any) => {
                            patchEntry(assistantId, {
                                error: {
                                    message: event?.message ?? globalConfig.API_ERROR_MESSAGE,
                                },
                            });
                        },
                    }
                );
            } catch (err) {
                patchEntry(assistantId, {
                    error: {
                        message: `⚠️ Could not reach the AG-UI backend at ${apiUrl}. ${
                            err instanceof Error ? err.message : String(err)
                        }`,
                    },
                });
            } finally {
                setGeneratingAnswer(false);
                setAwaitingResponse(false);
                setProgress((prev) => ({ ...prev, active: false }));
            }
        },
        [
            agent,
            apiUrl,
            generatingAnswer,
            handleCustomEvent,
            patchEntry,
            renderAssistantFromBuffer,
            upsertProgressStep,
        ]
    );

    const autoResize = useCallback(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
    }, []);

    const setQuestionInputValue = useCallback(
        (value: string) => {
            setInput(sanitizeInput(value));
            requestAnimationFrame(autoResize);
        },
        [autoResize]
    );

    const handleCancel = useCallback(() => {
        try {
            (agent as any).abortRun?.();
        } catch {
            // no-op
        }
        setGeneratingAnswer(false);
        setAwaitingResponse(false);
        setProgress((prev) => ({ ...prev, active: false }));
    }, [agent]);

    const resetChat = useCallback(() => {
        setChatThread([]);
        setIsChatStarted(false);
        setSelectedCitation(undefined);
        setSelectedEntryId(undefined);
        setShowCitations(false);
        setShowThoughtProcess(false);
        setProgress(emptyProgressState);
        handleCancel();
    }, [handleCancel]);

    const handleCitationClick = useCallback((citation: Citation, entry: ChatThreadEntry) => {
        setSelectedCitation(citation);
        setSelectedEntryId(entry.id);
        setShowCitations(true);
    }, []);

    const closeAside = useCallback(() => {
        setShowCitations(false);
        setShowThoughtProcess(false);
        setSelectedEntryId(undefined);
    }, []);

    const showDefaultPrompts =
        globalConfig.IS_DEFAULT_PROMPTS_ENABLED && !isChatStarted;

    const resetInputVisible = useMemo(() => input.length > 0, [input]);

    return (
        <div className="chat-component">
            <div id="overlay" className={`overlay ${asideOpen ? "active" : ""}`} />
            <section
                className={`chat__containerWrapper ${asideOpen ? "aside-open" : ""}`}
            >
                {globalConfig.IS_CUSTOM_BRANDING && !isChatStarted ? (
                    <ChatStage
                        svgIcon={iconLogo}
                        pagetitle={globalConfig.BRANDING_HEADLINE}
                        url={globalConfig.BRANDING_URL}
                    />
                ) : null}

                <section className="chat__container" id="chat-container">
                    {isChatStarted ? (
                        <>
                            <div className="chat__header--thread">
                                <ChatActionButton
                                    label={globalConfig.RESET_CHAT_BUTTON_TITLE}
                                    actionId="chat-reset-button"
                                    svgIcon={iconDelete}
                                    onClick={resetChat}
                                />
                            </div>
                            <ChatThread
                                chatThread={chatThread}
                                isDisabled={generatingAnswer}
                                isProcessingResponse={generatingAnswer}
                                selectedCitation={selectedCitation}
                                apiUrl={apiUrl}
                                onCitationClick={handleCitationClick}
                                onInput={send}
                            />
                        </>
                    ) : null}

                    {awaitingResponse ? (
                        <>
                            <LoadingIndicator label={globalConfig.LOADING_INDICATOR_TEXT} />
                            <ProgressPanel progress={progress} inline inFlight />
                        </>
                    ) : (
                        <ProgressPanel progress={progress} />
                    )}

                    {showDefaultPrompts ? (
                        <div className="chat__container">
                            <TeaserList
                                heading={teaserListTexts.HEADING_CHAT}
                                clickable
                                actionLabel={teaserListTexts.TEASER_CTA_LABEL}
                                teasers={teaserListTexts.DEFAULT_PROMPTS}
                                onTeaserClick={send}
                            />
                        </div>
                    ) : null}

                    <form
                        id="chat-form"
                        className="form__container form__container-sticky"
                        onSubmit={(event) => {
                            event.preventDefault();
                            send(input);
                        }}
                    >
                        <div className="chatbox__container container-col container-row">
                            <div className="chatbox__input-container display-flex-grow container-row">
                                <VoiceInputButton onVoiceInput={setQuestionInputValue} />
                                <textarea
                                    ref={textareaRef}
                                    className="chatbox__input display-flex-grow"
                                    data-testid="question-input"
                                    id="question-input"
                                    placeholder={globalConfig.CHAT_INPUT_PLACEHOLDER}
                                    aria-labelledby="chatbox-label"
                                    name="chatbox"
                                    rows={2}
                                    value={input}
                                    disabled={generatingAnswer}
                                    autoComplete="off"
                                    onChange={(event) => {
                                        setInput(event.target.value);
                                        autoResize();
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter" && !event.shiftKey) {
                                            event.preventDefault();
                                            send(input);
                                        }
                                    }}
                                />
                            </div>
                            {generatingAnswer ? (
                                <button
                                    className="chatbox__button"
                                    data-testid="cancel-question-button"
                                    type="button"
                                    title={globalConfig.CHAT_CANCEL_BUTTON_LABEL_TEXT}
                                    onClick={handleCancel}
                                >
                                    <RawSvg svg={iconCancel} />
                                </button>
                            ) : (
                                <button
                                    className="chatbox__button"
                                    data-testid="submit-question-button"
                                    type="submit"
                                    title={globalConfig.CHAT_BUTTON_LABEL_TEXT}
                                    disabled={generatingAnswer}
                                >
                                    <RawSvg svg={iconSend} />
                                </button>
                            )}
                            {resetInputVisible ? (
                                <button
                                    title={globalConfig.RESET_BUTTON_TITLE_TEXT}
                                    className="chatbox__button--reset"
                                    type="reset"
                                    id="resetBtn"
                                    onClick={() => setInput("")}
                                >
                                    {globalConfig.RESET_BUTTON_LABEL_TEXT}
                                </button>
                            ) : null}
                        </div>
                    </form>
                    <div className="chat__footer" ref={footerRef} />
                </section>

                {asideOpen ? (
                    <ChatDebugThoughtProcess
                        entry={selectedEntry}
                        selectedCitation={selectedCitation}
                        apiUrl={apiUrl}
                        showCitations={showCitations}
                        onCitationClick={setSelectedCitation}
                        onClose={closeAside}
                    />
                ) : null}
            </section>
        </div>
    );
}
