import { RawSvg } from "./RawSvg";

interface ChatStageProps {
    pagetitle: string;
    url: string;
    svgIcon: string;
}

// Ported from `chat-component/src/components/chat-stage.ts` (+ link-icon).
export function ChatStage({ pagetitle, url, svgIcon }: ChatStageProps) {
    return (
        <header className="chat-stage__header" data-testid="chat-branding">
            <a
                className="link-icon"
                title={pagetitle}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
            >
                <RawSvg svg={svgIcon} />
            </a>
            <h1 className="chat-stage__hl">{pagetitle}</h1>
        </header>
    );
}
