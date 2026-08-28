// Ported from `chat-component/src/utils/index.ts`. Turns the raw answer text
// returned by the backend (markdown, HTML or plain text with `[citations]` and
// `<<follow ups>>`) into sanitized HTML plus extracted citation and follow-up
// arrays. Kept as close to the original as possible so behaviour matches the
// original Lit component.

import DOMPurify from "dompurify";
import { marked } from "marked";
import type {
    Citation,
    ChatMessageText,
    ChatThreadEntry,
    ProcessTextReturn,
} from "./types";

marked.setOptions({
    gfm: true,
    breaks: true,
});

function renderMarkdown(text: string): string {
    const html = marked.parse(text ?? "") as string;
    return DOMPurify.sanitize(html);
}

function stripRepeatedHtmlSections(html: string): string {
    // Some backends return the same HTML block twice; trim any repeat starting
    // at the second <h2>Question.
    const anchor = "<h2>Question";
    const first = html.indexOf(anchor);
    if (first === -1) return html;
    const second = html.indexOf(anchor, first + anchor.length);
    if (second === -1) return html;
    return html.slice(0, second).trim();
}

export function processText(
    inputText: string,
    arrays: Array<Array<string> | Array<Citation>>
): ProcessTextReturn {
    // If the backend already returned HTML, bypass markdown/step parsing and
    // just sanitize.
    if (/<[a-z][\s\S]*>/i.test(inputText)) {
        const sanitized = stripRepeatedHtmlSections(DOMPurify.sanitize(inputText));
        arrays[0] = [];
        arrays[1] = [];
        arrays[2] = [];
        return { replacedText: sanitized, arrays };
    }

    // For markdown-structured responses, render as markdown without extracting
    // steps to avoid duplicate bullets.
    const hasMarkdownStructure =
        /^##?\s+/m.test(inputText) ||
        /^-\s+\*\*/m.test(inputText) ||
        /^[\-\*\•]\s+[A-Z]/m.test(inputText) ||
        /^[\-\*]\s+\w/m.test(inputText) ||
        /^\s*[\•\-\*]\s+/m.test(inputText) ||
        /[\u00B9\u00B2\u00B3\u2074-\u2079]/m.test(inputText) ||
        inputText.split(/^[\-\*\•]\s+/m).length > 3 ||
        /\[\[?[^\]]+\]?\]/g.test(inputText);

    if (hasMarkdownStructure) {
        const findCitations = /\[(.*?)]/g;
        const citation: Record<string, number> = {};
        let citations: Citation[] = [];
        let referenceCounter = 1;

        // Preprocess: Fix bullet formatting issues.
        const processedText = inputText
            .replace(/^([\•\-\*\u2022])[ \t]*\n([^\n\•\-\*\u2022])/gm, "- $2")
            .replace(/^[\•\-\*\u2022][ \t]*\n+(?=##|#\s)/gm, "")
            .replace(/^[\•\-\*\u2022][ \t]*\n{2,}/gm, "\n")
            .replace(/^(\s*)[\•\u2022]\s+/gm, "$1- ")
            .replace(/^(\s*)\*\s+(?!\*)/gm, "$1- ")
            .replace(/\n{3,}/g, "\n\n");

        let replacedText = processedText?.replace(findCitations, (_match, capture) => {
            const citationText = capture.trim().replace(/^\[/, "").replace(/]+$/, "");
            if (!citation[citationText]) {
                citation[citationText] = referenceCounter++;
            }
            const ref = citation[citationText];
            return `<sup class="citation"><a href="#citation-${ref}" class="citation-link" data-citation-ref="${ref}">${ref}</a></sup>`;
        });

        citations = Object.keys(citation).map((text, index) => ({
            ref: index + 1,
            text,
        }));
        arrays[0] = citations;
        arrays[1] = [];
        arrays[2] = [];

        replacedText = renderMarkdown(replacedText);
        return { replacedText, arrays };
    }

    const nextQuestionMatch = `Next questions:|<<([^>]+)>>`;
    const findCitations = /\[(.*?)]/g;
    const findFollowingSteps = /:(.*?)(?:Follow-up questions:|Next questions:|<<|$)/s;
    const findNextQuestions = /Next Questions:(.*?)$/s;
    const findQuestionsbyDoubleArrow = /<<([^<>]+)>>/g;
    const findNumberedItems = /^\d+\.\s/;
    const citation: Record<string, number> = {};
    let citations: Citation[] = [];
    let referenceCounter = 1;
    let replacedText = inputText?.replace(findCitations, (_match, capture) => {
        const citationText = capture.trim().replace(/^\[/, "").replace(/]+$/, "");
        if (!citation[citationText]) {
            citation[citationText] = referenceCounter++;
        }
        const ref = citation[citationText];
        return `<sup class="citation"><a href="#citation-${ref}" class="citation-link" data-citation-ref="${ref}">${ref}</a></sup>`;
    });
    citations = Object.keys(citation).map((text, index) => ({
        ref: index + 1,
        text,
    }));
    arrays[0] = citations;

    const hasNextQuestions = replacedText.includes(nextQuestionMatch);
    const followingStepsMatch = replacedText.match(findFollowingSteps);
    const followingStepsText = followingStepsMatch ? followingStepsMatch[1].trim() : "";
    const followingSteps = followingStepsText.split("\n").filter(Boolean);
    const cleanFollowingSteps = followingSteps.map((item) => {
        return renderMarkdown(item.replace(findNumberedItems, ""));
    });
    arrays[1] = cleanFollowingSteps;

    const nextRegex = hasNextQuestions ? findNextQuestions : findQuestionsbyDoubleArrow;
    const nextQuestionsMatch = replacedText.match(nextRegex) ?? [];
    let nextQuestions: string[] = [];
    nextQuestions = cleanUpFollowUp([...(nextQuestionsMatch as string[])]);

    const stepsIndex = replacedText.indexOf("s:");
    replacedText = stepsIndex !== -1 ? inputText.substring(0, stepsIndex + 6) : inputText;
    replacedText = renderMarkdown(replacedText);

    arrays[2] = nextQuestions;
    return { replacedText, arrays };
}

// Clean up responses with << and >>
export function cleanUpFollowUp(followUpList: string[]): string[] {
    if (followUpList && followUpList.length > 0 && followUpList[0].startsWith("<<")) {
        followUpList = followUpList.map((followUp) =>
            followUp.replace("<<", "").replace(">>", "")
        );
    }
    return followUpList;
}

// Get the current timestamp to display with the chat message
export function getTimestamp(): string {
    return new Date().toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "numeric",
        hour12: true,
    });
}

export function chatEntryToString(entry: ChatThreadEntry): string {
    const message = entry.text
        .map(
            (textEntry) =>
                textEntry.value +
                "\n\n" +
                textEntry.followingSteps?.map((s, i) => `${i + 1}.` + s).join("\n")
        )
        .join("\n\n")
        .replace(/<sup[^>]*>(.*?)<\/sup>/g, ""); // remove the <sup> tags from the message

    return message;
}

/**
 * Run `processText` and fold the result back onto a single assistant entry.
 * Used by the orchestrator on every streamed delta so the rendered bubble,
 * citations and follow-up questions stay in sync with the accumulated text.
 */
export function buildAssistantText(raw: string): {
    text: ChatMessageText;
    citations: Citation[];
    followupQuestions: string[];
} {
    const arrays: Array<Array<string> | Array<Citation>> = [[], [], []];
    const { replacedText } = processText(raw, arrays);
    const citations = (arrays[0] as Citation[]) ?? [];
    const followingSteps = (arrays[1] as string[]) ?? [];
    const followupQuestions = (arrays[2] as string[]) ?? [];
    return {
        text: { value: replacedText, ...(followingSteps.length ? { followingSteps } : {}) },
        citations,
        followupQuestions,
    };
}
