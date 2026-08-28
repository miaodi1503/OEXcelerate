// Data model for the chat components, ported from the Lit `chat-component`
// package (`src/types.d.ts`). Kept framework-agnostic so the React components
// and the AG-UI orchestrator share a single shape.

export interface ChatMessageText {
    value: string;
    followingSteps?: string[];
}

export interface Citation {
    ref: number;
    text: string;
}

export interface ChatThreadEntry {
    id: string;
    text: ChatMessageText[];
    citations?: Citation[];
    followupQuestions?: string[];
    isUserMessage: boolean;
    timestamp: string;
    error?: {
        message: string;
    };
    thoughts?: string;
    dataPoints?: string[];
    pdfUrl?: string;
    totalTimeMs?: number;
    tokenCount?: number;
}

export interface ProcessTextReturn {
    replacedText: string;
    arrays: Array<Array<string> | Array<Citation>>;
}

export interface InputValue {
    value: string;
}

/** A single workflow step surfaced in the progress panel. */
export type ProgressStatus =
    | "pending"
    | "started"
    | "in-progress"
    | "revision"
    | "completed"
    | "failed";
