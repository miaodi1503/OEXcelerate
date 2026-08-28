import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { LoadingIndicator } from "./LoadingIndicator";
import { globalConfig } from "../config";

interface JsonContent {
    title?: string;
    content?: string;
    summary?: string;
    source_type?: string;
}

interface DocumentPreviewerProps {
    url?: string;
    /** Decoded source document name, shown as the preview caption. */
    fileName?: string;
    /** Cited section/chunk index, shown alongside the caption. */
    section?: string;
}

/**
 * Format raw text content with proper HTML for display. Ported from
 * `chat-component/src/components/document-previewer.ts`.
 */
function formatContent(text: string): string {
    if (!text) return "";
    if (/<[a-z][\s\S]*>/i.test(text)) {
        return DOMPurify.sanitize(text);
    }
    let processed = text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\\n/g, "\n")
        .replace(/^###\s+(.+)$/gm, "<h4>$1</h4>")
        .replace(/^##\s+(.+)$/gm, "<h3>$1</h3>")
        .replace(/^#\s+(.+)$/gm, "<h2>$1</h2>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/__([^_]+)__/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>")
        .replace(/_([^_]+)_/g, "<em>$1</em>")
        .replace(/^[\-\•]\s+(.+)$/gm, "<li>$1</li>")
        .replace(/^\d+\.\s+(.+)$/gm, "<li>$1</li>")
        .replace(/((?:<li>.*<\/li>\n?)+)/g, "<ul>$1</ul>")
        .replace(/\n\n+/g, "</p><p>")
        .replace(/\n/g, "<br>");

    if (
        !processed.startsWith("<h") &&
        !processed.startsWith("<ul") &&
        !processed.startsWith("<ol")
    ) {
        processed = "<p>" + processed + "</p>";
    }
    processed = processed.replace(/<p>\s*<\/p>/g, "");
    return DOMPurify.sanitize(processed);
}

// Ported from `chat-component/src/components/document-previewer.ts`, then
// adapted to embed the actual source PDF. The `/cached` endpoint (a BFF route,
// added server-side) streams the source document's bytes as `application/pdf`
// with server-side auth to the private blob — so no SAS ever reaches the
// browser and the request stays same-origin (no CORS). An optional
// `X-Cited-Page` response header carries the page that maps to the cited
// section, used to open the viewer at that page.
export function DocumentPreviewer({ url, fileName, section }: DocumentPreviewerProps) {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | undefined>();
    const [previewContent, setPreviewContent] = useState<string | undefined>();
    const [jsonContent, setJsonContent] = useState<JsonContent | undefined>();
    const [pdfSrc, setPdfSrc] = useState<string | undefined>();

    useEffect(() => {
        if (!url) return;
        let cancelled = false;
        let objectUrl: string | undefined;

        (async () => {
            setLoading(true);
            setError(undefined);
            setPreviewContent(undefined);
            setJsonContent(undefined);
            setPdfSrc(undefined);
            try {
                const response = await fetch(url);
                const contentType = response.headers.get("content-type") || "";
                if (!response.ok) {
                    try {
                        const errorJson = await response.json();
                        if (!cancelled)
                            setError(errorJson.content || `Error loading content (${response.status})`);
                    } catch {
                        if (!cancelled) setError(`Error loading content (${response.status})`);
                    }
                    return;
                }
                if (contentType.includes("application/pdf")) {
                    // BFF streamed the PDF bytes: wrap them in an object URL so the
                    // browser's built-in PDF viewer renders them same-origin.
                    const blob = await response.blob();
                    if (cancelled) return;
                    objectUrl = URL.createObjectURL(blob);
                    const citedPage = response.headers.get("x-cited-page");
                    setPdfSrc(citedPage ? `${objectUrl}#page=${citedPage}` : objectUrl);
                } else if (contentType.includes("application/json")) {
                    const json = (await response.json()) as JsonContent;
                    if (!cancelled) setJsonContent(json);
                } else if (url.endsWith(".md") || contentType.includes("text/markdown")) {
                    const text = await response.text();
                    if (!cancelled) setPreviewContent(marked.parse(text) as string);
                } else if (!cancelled) {
                    setPreviewContent(undefined);
                }
            } catch {
                if (!cancelled) setError("Failed to load content");
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [url]);

    const caption =
        fileName || section ? (
            <div className="content-preview__caption">
                {fileName ? <span className="content-preview__name">{fileName}</span> : null}
                {section ? (
                    <span className="content-preview__section">Section {section}</span>
                ) : null}
            </div>
        ) : null;

    if (loading) return <LoadingIndicator label={globalConfig.LOADING_TEXT} />;

    if (pdfSrc) {
        return (
            <div className="content-preview">
                {caption}
                <iframe
                    className="content-preview__pdf"
                    title={fileName ? `Preview of ${fileName}` : "Document preview"}
                    src={pdfSrc}
                    width="100%"
                    height="850px"
                />
            </div>
        );
    }

    if (jsonContent) {
        const title = jsonContent.title || fileName || "Evidence";
        const content = jsonContent.content || jsonContent.summary || "No content available";
        const sourceType = jsonContent.source_type;
        return (
            <div className="content-preview">
                {caption}
                <h3>{title}</h3>
                <div
                    className="content-body"
                    dangerouslySetInnerHTML={{ __html: formatContent(content) }}
                />
                {sourceType ? <div className="source-type">Source: {sourceType}</div> : null}
            </div>
        );
    }

    if (previewContent) {
        return (
            <div className="content-preview">
                {caption}
                <div dangerouslySetInnerHTML={{ __html: previewContent }} />
            </div>
        );
    }

    // Fetch failed (or the /cached endpoint isn't deployed yet): show the
    // decoded source instead of a broken viewer.
    return (
        <div className="content-preview content-preview--unavailable">
            {caption}
            <p className="content-preview__note">
                {error
                    ? `Couldn’t load the source document: ${error}.`
                    : "The source document preview isn’t available in this environment yet."}
            </p>
        </div>
    );
}
