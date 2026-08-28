export interface Teaser {
    description: string;
}

interface TeaserListProps {
    teasers: Teaser[];
    heading?: string;
    actionLabel?: string;
    alwaysRow?: boolean;
    clickable?: boolean;
    onTeaserClick?: (value: string) => void;
}

// Ported from `chat-component/src/components/teaser-list-component.ts`.
export function TeaserList({
    teasers,
    heading,
    actionLabel,
    alwaysRow = false,
    clickable = false,
    onTeaserClick,
}: TeaserListProps) {
    const handleClick = (teaser: Teaser, event: React.MouseEvent) => {
        event.preventDefault();
        onTeaserClick?.(teaser.description);
    };

    return (
        <div className="teaser-list-container">
            {heading ? <h1 className="headline">{heading}</h1> : null}
            <ul className={`teaser-list ${alwaysRow ? "always-row" : ""}`}>
                {teasers.map((teaser, index) => (
                    <li className="teaser-list-item" key={`${teaser.description}-${index}`}>
                        {clickable ? (
                            <a
                                role="button"
                                href="#"
                                data-testid="default-question"
                                onClick={(event) => handleClick(teaser, event)}
                            >
                                {teaser.description}
                                <span className="teaser-click-label">{actionLabel}</span>
                            </a>
                        ) : (
                            teaser.description
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
}
