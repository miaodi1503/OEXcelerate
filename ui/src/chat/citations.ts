// Client-side decoding of backend citation tokens.
//
// The oexcelerate workflow (Foundry) backend emits citation identifiers shaped
// like:
//
//   1dd8b90f0acc_aHR0cHM6Ly8...cGRm0_text_sections_159
//   └── doc hash  └── base64(source URL) └┬┘ └── chunk/section index
//                                         page part
//
// This differs from the original chat-component, whose backend returned plain
// filenames (e.g. `doc.pdf`) that `parseCitations` used verbatim and `/cached/`
// resolved. That original UI has no decoder for this token shape, so we add one
// here. The base64 middle segment decodes to the source URL (typically a
// private blob), letting us derive a human-readable document name and the cited
// section number entirely in the browser — no `/cached` or `/content` backend
// endpoint required. Fetching the actual section *body* still needs a backend
// content endpoint (tracked separately); this module only recovers metadata.

export interface CitationSourceInfo {
    /** The original, unparsed citation token. */
    raw: string;
    /** Decoded source document file name, e.g. `peds_2025_AHA_guideline.pdf`. */
    fileName?: string;
    /** Decoded source URL (may be a private blob that returns 403 if opened). */
    url?: string;
    /** Cited chunk/section index, e.g. `159`. */
    section?: string;
}

function base64Decode(input: string): string | undefined {
    try {
        let normalized = input.replace(/-/g, "+").replace(/_/g, "/");
        const mod = normalized.length % 4;
        // A remainder of 1 can never be valid base64.
        if (mod === 1) return undefined;
        if (mod) normalized += "=".repeat(4 - mod);
        const binary = atob(normalized);
        const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {
        return undefined;
    }
}

/**
 * Decode the longest base64 prefix of `segment` that yields a clean URL. The
 * token often carries a trailing page-part digit after the base64, so we trim
 * from the end and prefer a decode that resolves to a file with an extension.
 */
function decodeSourceUrl(segment: string): string | undefined {
    let fallback: string | undefined;
    for (let end = segment.length; end >= 12; end--) {
        const decoded = base64Decode(segment.slice(0, end));
        if (!decoded) continue;
        if (!/^https?:\/\//i.test(decoded)) continue;
        // Reject decodes with control characters (partial/garbage tails).
        if (/[\u0000-\u001f\u007f]/.test(decoded)) continue;
        // A URL ending in a file extension is the fully-formed decode.
        if (/\.[a-z0-9]{2,5}$/i.test(decoded)) return decoded;
        if (!fallback) fallback = decoded;
    }
    return fallback;
}

function fileNameFromUrl(url: string): string | undefined {
    let path = url;
    try {
        path = new URL(url).pathname;
    } catch {
        // keep the raw string if it isn't a parseable URL
    }
    const last = path.split("/").filter(Boolean).pop();
    if (!last) return undefined;
    try {
        return decodeURIComponent(last);
    } catch {
        return last;
    }
}

/** Parse a single citation token into readable source metadata. */
export function parseCitationSource(token: string): CitationSourceInfo {
    const raw = token.trim();
    const section = raw.match(/_text_sections?_(\d+)\b/i)?.[1];
    // Drop the `_text_sections_<n>` suffix (and anything after it).
    let core = raw.replace(/_text_sections?_\d+.*$/i, "");
    // Drop a leading hex document-hash prefix, e.g. `1dd8b90f0acc_`.
    core = core.replace(/^[0-9a-f]{6,}_/i, "");
    const url = decodeSourceUrl(core);
    const fileName = url ? fileNameFromUrl(url) : undefined;
    return { raw, fileName, url, section };
}

/** A citation's text may bundle several `;`-separated tokens. */
export function parseCitationSources(text: string): CitationSourceInfo[] {
    return text
        .split(/\s*;\s*/)
        .map((token) => token.trim())
        .filter(Boolean)
        .map(parseCitationSource);
}

/** Human-readable label for a citation's text (used in the citation list). */
export function citationLabel(text: string): string {
    const sources = parseCitationSources(text);
    if (sources.length === 0) return text;
    return sources
        .map((source) => {
            const name = source.fileName ?? source.raw;
            return source.section ? `${name} · §${source.section}` : name;
        })
        .join("; ");
}
