import { RawSvg } from "./RawSvg";
import { iconSpinner } from "../icons";

interface LoadingIndicatorProps {
    label?: string;
}

// Ported from `chat-component/src/components/loading-indicator.ts`.
export function LoadingIndicator({ label = "" }: LoadingIndicatorProps) {
    return (
        <p className="loading-indicator" data-testid="loading-indicator" aria-label={label}>
            <RawSvg className="loading-indicator__spinner" svg={iconSpinner} />
            <span>{label}</span>
        </p>
    );
}
