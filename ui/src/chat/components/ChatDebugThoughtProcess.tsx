import { ChatActionButton } from "./ChatActionButton";
import { CitationList } from "./CitationList";
import { DocumentPreviewer } from "./DocumentPreviewer";
import { TeaserList } from "./TeaserList";
import { Tabs, type TabContent } from "./Tabs";
import { iconClose } from "../icons";
import { globalConfig } from "../config";
import { parseCitationSources } from "../citations";
import type { Citation, ChatThreadEntry } from "../types";

interface ChatDebugThoughtProcessProps {
    entry?: ChatThreadEntry;
    selectedCitation?: Citation;
    apiUrl?: string;
    showCitations?: boolean;
    onCitationClick: (citation: Citation) => void;
    onClose: () => void;
}

function formatValueForDisplay(value: unknown): string {
    if (typeof value === "string") {
        return value.replace(/\\n/g, "\n").replace(/\\t/g, "  ").replace(/\\"/g, '"');
    }
    if (typeof value === "object" && value !== null) {
        const formatted = JSON.parse(
            JSON.stringify(value, (_, v) =>
                typeof v === "string" ? v.replace(/\\n/g, "\n").replace(/\\t/g, "  ") : v
            )
        );
        return JSON.stringify(formatted, null, 2);
    }
    return String(value);
}

function isEmptyValue(value: unknown): boolean {
    if (value === null || value === undefined || value === "") return true;
    if (typeof value === "object") {
        if (Array.isArray(value)) return value.length === 0;
        return Object.keys(value as object).length === 0;
    }
    return false;
}

function isDirectResponse(parsed: Record<string, unknown>): boolean {
    const router = parsed.router;
    if (router && typeof router === "object") {
        return (router as Record<string, unknown>).action === "respond";
    }
    return false;
}

function CollapsibleSection({
    sectionKey,
    value,
    isOpen,
}: {
    sectionKey: string;
    value: unknown;
    isOpen: boolean;
}) {
    const valueStr = formatValueForDisplay(value);
    const previewLength = 80;
    const preview =
        valueStr.length > previewLength
            ? valueStr.substring(0, previewLength).replace(/\n/g, " ") + "..."
            : valueStr.replace(/\n/g, " ");
    return (
        <details className="telemetry-section" open={isOpen}>
            <summary className="telemetry-summary">
                <span className="telemetry-key">{sectionKey}</span>
                <span className="telemetry-preview">{preview}</span>
            </summary>
            <div className="telemetry-content">
                <pre>{valueStr}</pre>
            </div>
        </details>
    );
}

function Telemetry({ telemetry }: { telemetry?: string }) {
    if (!telemetry) return null;
    try {
        const parsed = JSON.parse(telemetry);
        if (parsed && typeof parsed === "object") {
            const isDirect = isDirectResponse(parsed);
            const entries = Object.entries(parsed).filter(([, value]) => !isEmptyValue(value));
            const openByDefault = isDirect
                ? ["router", "meta"]
                : ["meta", "router", "search"];
            return (
                <div className="telemetry-list collapsible">
                    {isDirect ? (
                        <div className="workflow-type-badge direct">Direct Response</div>
                    ) : null}
                    {entries.map(([key, value]) => (
                        <CollapsibleSection
                            key={key}
                            sectionKey={key}
                            value={value}
                            isOpen={openByDefault.includes(key)}
                        />
                    ))}
                </div>
            );
        }
    } catch {
        // fall through to raw rendering
    }
    return (
        <p
            className="tab-component__paragraph"
            dangerouslySetInnerHTML={{ __html: telemetry }}
        />
    );
}

/**
 * Get the appropriate URL for a citation based on its type. Ported from
 * `ChatDebugThoughtProcessController.getCitationUrl`.
 */
function getCitationUrl(citation: Citation | undefined, apiUrl?: string): string {
    if (!citation || !apiUrl) return "";
    const primary = parseCitationSources(citation.text)[0];
    const token = primary?.raw ?? citation.text ?? "";
    const text = citation.text || "";
    const baseUrl = apiUrl.replace(/\/$/, "");
    const isArtifactDownload = /\.(pdf|docx|txt|json)$/i.test(text) || text.startsWith("runs/");
    if (isArtifactDownload) {
        return `${baseUrl}/content/${encodeURIComponent(token)}`;
    }
    return `${baseUrl}/cached/${encodeURIComponent(token)}`;
}

// Ported from `chat-component/src/components/chat-debug-thought-process.ts`.
export function ChatDebugThoughtProcess({
    entry,
    selectedCitation,
    apiUrl,
    showCitations,
    onCitationClick,
    onClose,
}: ChatDebugThoughtProcessProps) {
    const tabs: TabContent[] = [
        { id: "tab-thought-process", label: globalConfig.THOUGHT_PROCESS_LABEL },
        { id: "tab-support-context", label: globalConfig.SUPPORT_CONTEXT_LABEL },
        { id: "tab-citations", label: globalConfig.CITATIONS_TAB_LABEL },
    ];

    const citationUrl = getCitationUrl(selectedCitation, apiUrl);
    const primarySource = selectedCitation
        ? parseCitationSources(selectedCitation.text)[0]
        : undefined;

    const panels: Record<string, React.ReactNode> = {
        "tab-thought-process": (
            <div className="tab-component__content">
                {entry?.thoughts ? <Telemetry telemetry={entry.thoughts} /> : null}
            </div>
        ),
        "tab-support-context": (
            <div className="tab-component__content">
                {entry?.dataPoints ? (
                    <TeaserList
                        alwaysRow
                        teasers={entry.dataPoints.map((d) => ({ description: d }))}
                    />
                ) : null}
            </div>
        ),
        "tab-citations": (
            <div className="tab-component__content">
                {entry?.citations ? (
                    <>
                        <CitationList
                            citations={entry.citations}
                            label={globalConfig.CITATIONS_LABEL}
                            selectedCitation={selectedCitation}
                            onCitationClick={onCitationClick}
                        />
                        {selectedCitation ? (
                            <DocumentPreviewer
                                url={citationUrl}
                                fileName={primarySource?.fileName}
                                section={primarySource?.section}
                            />
                        ) : null}
                        {selectedCitation && apiUrl ? (
                            <a
                                className="download-link"
                                href={citationUrl}
                                target="_blank"
                                rel="noreferrer"
                            >
                                Open source PDF
                            </a>
                        ) : null}
                    </>
                ) : null}
            </div>
        ),
    };

    return (
        <aside className="aside" data-testid="aside-thought-process">
            <div className="aside__header">
                <ChatActionButton
                    label={globalConfig.HIDE_THOUGH_PROCESS_BUTTON_LABEL_TEXT}
                    actionId="chat-hide-thought-process"
                    svgIcon={iconClose}
                    onClick={onClose}
                />
            </div>
            <Tabs
                tabs={tabs}
                selectedTabId={showCitations ? "tab-citations" : "tab-thought-process"}
                panels={panels}
            />
        </aside>
    );
}
