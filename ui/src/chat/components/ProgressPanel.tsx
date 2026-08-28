import type { ProgressStatus } from "../types";

export interface ProgressState {
    /** step key -> status */
    steps: Record<string, ProgressStatus | string>;
    /** step key -> detail text */
    details: Record<string, string>;
    /** step key -> timing */
    times: Record<string, { start: number; end?: number }>;
    active: boolean;
    events: string[];
}

export const emptyProgressState: ProgressState = {
    steps: {},
    details: {},
    times: {},
    active: false,
    events: [],
};

const ALL_STEPS = [
    "Workflow",
    "Router",
    "Direct Response",
    "Memory Response",
    "Evidence Search",
    "Internal Search",
    "Web Search",
    "Evidence Analysis",
    "Report Writing",
    "Quality Assurance",
    "Judges",
    "Supervisor",
];

const STEP_DISPLAY_NAMES: Record<string, string> = {
    Workflow: "Workflow",
    Router: "Router Agent",
    "Direct Response": "Response Agent",
    "Memory Response": "Memory Agent",
    "Evidence Search": "Search Agents",
    "Internal Search": "Internal Search Agent",
    "Web Search": "Web Search Agent",
    "Evidence Analysis": "Analysis Agent",
    "Report Writing": "Writer Agent",
    "Quality Assurance": "QA Agent",
    Judges: "Judge Agents",
    Supervisor: "Supervisor Agent",
};

const STATUS_META: Record<string, { icon: string; label: string; cssClass: string }> = {
    pending: { icon: "○", label: "Pending", cssClass: "pending" },
    started: { icon: "◐", label: "In Progress", cssClass: "in-progress" },
    "in-progress": { icon: "◐", label: "In Progress", cssClass: "in-progress" },
    revision: { icon: "↻", label: "Revising", cssClass: "revision" },
    completed: { icon: "●", label: "Complete", cssClass: "completed" },
    failed: { icon: "✖", label: "Failed", cssClass: "failed" },
};

function truncate(text: string, max = 300): string {
    if (!text) return "";
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1)}…`;
}

function formatDuration(ms: number): string {
    if (ms < 1000) return `${ms}ms`;
    const seconds = ms / 1000;
    if (seconds < 60) return `${seconds.toFixed(1)}s`;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.round(seconds % 60);
    return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
}

interface ProgressPanelProps {
    progress: ProgressState;
    inline?: boolean;
    inFlight?: boolean;
}

// Ported from `renderProgressPanel` in `chat-component/src/components/chat-component.ts`.
export function ProgressPanel({ progress, inline = false, inFlight = false }: ProgressPanelProps) {
    const { steps, details, times, active, events } = progress;
    const hasEvents = events.length > 0 || Object.keys(steps).length > 0;
    if ((!hasEvents && !inFlight) || (!active && !inFlight)) return null;

    const knownActive = ALL_STEPS.filter((step) => steps[step]);
    const extraActive = Object.keys(steps).filter((step) => !ALL_STEPS.includes(step));
    const activeSteps = [...knownActive, ...extraActive];

    let lastInProgressIndex = -1;
    activeSteps.forEach((step, index) => {
        const status = steps[step] || "pending";
        if (status === "in-progress" || status === "started" || status === "revision") {
            lastInProgressIndex = index;
        }
    });

    const getStepDuration = (step: string): string => {
        const timing = times[step];
        if (!timing) return "";
        const endTime = timing.end || Date.now();
        return formatDuration(endTime - timing.start);
    };

    const entries = activeSteps.map((step, index) => {
        const status = steps[step] || "pending";
        const detail = details[step];
        const meta = STATUS_META[status] || STATUS_META.pending;
        const isLatestActive = inFlight && index === lastInProgressIndex;
        const duration = getStepDuration(step);
        const displayName = STEP_DISPLAY_NAMES[step] || step;
        return (
            <div className={`progress-step-item ${meta.cssClass}`} key={step}>
                <div className="step-indicator">
                    {isLatestActive ? (
                        <span className="progress-spinner" />
                    ) : (
                        <span
                            className={`step-icon ${
                                meta.cssClass === "in-progress" ? "pulse" : ""
                            }`}
                        >
                            {meta.icon}
                        </span>
                    )}
                </div>
                <div className="step-content">
                    <div className="step-header">
                        <span className="step-name">{displayName}</span>
                        <div className="step-meta">
                            {duration ? <span className="step-duration">{duration}</span> : null}
                            <span className="step-status-label">{meta.label}</span>
                        </div>
                    </div>
                    {detail ? <div className="step-detail">{truncate(detail)}</div> : null}
                </div>
            </div>
        );
    });

    const routerReason = details["Router"] || details["router_reason"] || "";

    return (
        <div className={`progress-panel-modern ${inline ? "inline" : ""}`}>
            <div className="progress-header-modern">
                <div className="progress-title-section">
                    <span className="progress-icon">{inFlight ? "⚡" : "✓"}</span>
                    <span className="progress-title">
                        Workflow {inFlight ? "In Progress" : "Complete"}
                    </span>
                </div>
                {inFlight && entries.length === 0 ? <span className="progress-spinner" /> : null}
            </div>
            <div className="progress-steps-container">
                {entries.length > 0 ? (
                    entries
                ) : (
                    <div className="progress-step-item in-progress">
                        <div className="step-indicator">
                            <span className="progress-spinner" />
                        </div>
                        <div className="step-content">
                            <div className="step-header">
                                <span className="step-name">Initializing</span>
                                <span className="step-status-label">Starting workflow...</span>
                            </div>
                        </div>
                    </div>
                )}
            </div>
            {routerReason && !inFlight ? (
                <div className="router-reason">
                    <span className="router-reason-label">Router Decision:</span>
                    {truncate(routerReason, 500)}
                </div>
            ) : null}
        </div>
    );
}
