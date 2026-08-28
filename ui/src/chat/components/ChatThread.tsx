import { useState } from "react";
import { ChatActionButton } from "./ChatActionButton";
import { CitationList } from "./CitationList";
import { FollowUpQuestions } from "./FollowUpQuestions";
import { iconCopy, iconSuccess } from "../icons";
import { globalConfig } from "../config";
import { chatEntryToString } from "../processText";
import type { Citation, ChatMessageText, ChatThreadEntry } from "../types";

interface ChatThreadProps {
    chatThread: ChatThreadEntry[];
    isDisabled: boolean;
    isProcessingResponse: boolean;
    selectedCitation?: Citation;
    apiUrl?: string;
    onCitationClick: (citation: Citation, entry: ChatThreadEntry) => void;
    onInput: (value: string) => void;
}

function formatDuration(ms: number | undefined): string {
    if (!ms) return "";
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    if (minutes > 0) return `${minutes}m ${remainingSeconds}s`;
    return `${seconds}s`;
}

function formatTokenCount(count: number | undefined): string {
    if (!count) return "";
    if (count >= 1000) return `${(count / 1000).toFixed(1)}k tokens`;
    return `${count} tokens`;
}

// Intercepts clicks on inline citation links (rendered by processText) and
// scrolls to / highlights the matching citation in the citation list.
function handleInlineCitationClick(event: React.MouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const citationLink = target.closest("a.citation-link, a[data-citation-ref]");
    if (!citationLink) return;
    event.preventDefault();
    const ref = citationLink.getAttribute("data-citation-ref");
    if (!ref) return;
    const citationElement = document.getElementById(`citation-${ref}`);
    if (citationElement) {
        citationElement.scrollIntoView({ behavior: "smooth", block: "center" });
        citationElement.classList.add("citation-highlight");
        setTimeout(() => citationElement.classList.remove("citation-highlight"), 2000);
    }
}

// Ported from `chat-component/src/components/chat-thread-component.ts`.
export function ChatThread({
    chatThread,
    isDisabled,
    selectedCitation,
    apiUrl,
    onCitationClick,
    onInput,
}: ChatThreadProps) {
    const [copiedIds, setCopiedIds] = useState<Record<string, boolean>>({});

    const copyToClipboard = (entry: ChatThreadEntry) => {
        navigator.clipboard.writeText(chatEntryToString(entry));
        setCopiedIds((prev) => ({ ...prev, [entry.id]: true }));
    };

    const renderTextEntry = (textEntry: ChatMessageText, key: number) => (
        <div className="chat_txt--entry-container" key={key}>
            <p
                className="chat__txt--entry"
                dangerouslySetInnerHTML={{ __html: textEntry.value }}
            />
            {textEntry.followingSteps && textEntry.followingSteps.length > 0 ? (
                <ol className="items__list steps">
                    {textEntry.followingSteps.map((followingStep, index) => (
                        <li
                            className="items__listItem--step"
                            key={index}
                            dangerouslySetInnerHTML={{ __html: followingStep }}
                        />
                    ))}
                </ol>
            ) : null}
        </div>
    );

    const renderPdfDownload = (entry: ChatThreadEntry) => {
        if (!entry.pdfUrl || entry.isUserMessage) return null;
        const baseUrl = apiUrl?.replace(/\/$/, "") || "";
        const fullPdfUrl = entry.pdfUrl.startsWith("http")
            ? entry.pdfUrl
            : `${baseUrl}${entry.pdfUrl}`;
        return (
            <div className="chat__pdf-download">
                <a
                    href={fullPdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pdf-download-link"
                    title="Download PDF Report"
                >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" />
                    </svg>
                    Download PDF Report
                </a>
            </div>
        );
    };

    return (
        <ul className="chat__list" aria-live="assertive" onClick={handleInlineCitationClick}>
            {chatThread.map((message) => {
                const isCopied = copiedIds[message.id];
                return (
                    <li
                        className={`chat__listItem ${message.isUserMessage ? "user-message" : ""}`}
                        key={message.id}
                    >
                        <div className={`chat__txt ${message.isUserMessage ? "user-message" : ""}`}>
                            {!message.isUserMessage ? (
                                <header className="chat__header">
                                    <div className="chat__header--button">
                                        <ChatActionButton
                                            label={globalConfig.COPY_RESPONSE_BUTTON_LABEL_TEXT}
                                            svgIcon={isCopied ? iconSuccess : iconCopy}
                                            isDisabled={isDisabled}
                                            actionId="copy-to-clipboard"
                                            tooltip={
                                                isCopied
                                                    ? globalConfig.COPIED_SUCCESSFULLY_MESSAGE
                                                    : globalConfig.COPY_RESPONSE_BUTTON_LABEL_TEXT
                                            }
                                            onClick={() => copyToClipboard(message)}
                                        />
                                    </div>
                                </header>
                            ) : null}

                            {message.text.map((textEntry, index) =>
                                renderTextEntry(textEntry, index)
                            )}

                            {renderPdfDownload(message)}

                            {message.citations && message.citations.length > 0 ? (
                                <div className="chat__citations">
                                    <CitationList
                                        citations={message.citations}
                                        label={globalConfig.CITATIONS_LABEL}
                                        selectedCitation={selectedCitation}
                                        onCitationClick={(citation) =>
                                            onCitationClick(citation, message)
                                        }
                                    />
                                </div>
                            ) : null}

                            {!message.isUserMessage ? (
                                <FollowUpQuestions entry={message} onInput={onInput} />
                            ) : null}

                            {message.error ? (
                                <p className="chat__txt error">{message.error.message}</p>
                            ) : null}
                        </div>
                        <p className="chat__txt--info">
                            <span className="timestamp">{message.timestamp}</span>,{" "}
                            <span className="user">
                                {message.isUserMessage ? "You" : globalConfig.USER_IS_BOT}
                            </span>
                            {!message.isUserMessage && message.totalTimeMs ? (
                                <span className="stats"> • {formatDuration(message.totalTimeMs)}</span>
                            ) : null}
                            {!message.isUserMessage && message.tokenCount ? (
                                <span className="stats"> • {formatTokenCount(message.tokenCount)}</span>
                            ) : null}
                        </p>
                    </li>
                );
            })}
        </ul>
    );
}
