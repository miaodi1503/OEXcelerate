import { RawSvg } from "./RawSvg";

interface ChatActionButtonProps {
    label: string;
    svgIcon: string;
    isDisabled?: boolean;
    actionId: string;
    tooltip?: string;
    onClick?: (event: React.MouseEvent) => void;
}

// Ported from `chat-component/src/components/chat-action-button.ts`.
export function ChatActionButton({
    label,
    svgIcon,
    isDisabled = false,
    actionId,
    tooltip,
    onClick,
}: ChatActionButtonProps) {
    return (
        <button
            className="chat-action-button"
            title={label}
            data-testid={actionId}
            disabled={isDisabled}
            onClick={onClick}
        >
            <span>{tooltip ?? label}</span>
            <RawSvg svg={svgIcon} />
        </button>
    );
}
