import { citationLabel } from "../citations";
import type { Citation } from "../types";

interface CitationListProps {
    citations?: Citation[];
    label?: string;
    selectedCitation?: Citation;
    onCitationClick?: (citation: Citation) => void;
}

function compareCitation(a?: Citation, b?: Citation): boolean {
    return Boolean(a && b && a.text === b.text);
}

// Ported from `chat-component/src/components/citation-list.ts`.
export function CitationList({
    citations,
    label,
    selectedCitation,
    onCitationClick,
}: CitationListProps) {
    if (!citations || citations.length === 0) return null;

    return (
        <ol className="items__list citation-items">
            {label ? <h3 className="subheadline--small">{label}</h3> : null}
            {citations.map((citation) => (
                <li
                    key={citation.ref}
                    id={`citation-${citation.ref}`}
                    className={`items__listItem ${
                        compareCitation(citation, selectedCitation) ? "active" : ""
                    }`}
                >
                    <button
                        type="button"
                        className="items__link"
                        data-testid="citation"
                        title={citation.text}
                        onClick={() => onCitationClick?.(citation)}
                    >
                        {citation.ref}. {citationLabel(citation.text)}
                    </button>
                </li>
            ))}
        </ol>
    );
}
