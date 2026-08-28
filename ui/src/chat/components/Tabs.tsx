import { useEffect, useState } from "react";

export interface TabContent {
    id: string;
    label: string;
}

interface TabsProps {
    tabs: TabContent[];
    selectedTabId?: string;
    /** Content keyed by tab id, mirroring the original `slot="<id>"` usage. */
    panels: Record<string, React.ReactNode>;
}

// Ported from `chat-component/src/components/tab-component.ts`.
export function Tabs({ tabs, selectedTabId, panels }: TabsProps) {
    const [active, setActive] = useState<string | undefined>(
        selectedTabId ?? tabs[0]?.id
    );

    useEffect(() => {
        if (selectedTabId) setActive(selectedTabId);
    }, [selectedTabId]);

    return (
        <div className="tab-component">
            <nav>
                <ul className="tab-component__list" role="tablist">
                    {tabs.map((tab) => {
                        const isSelected = tab.id === active;
                        return (
                            <li className="tab-component__listItem" key={tab.id}>
                                <a
                                    id={tab.id}
                                    className={`tab-component__link ${isSelected ? "active" : ""}`}
                                    role="tab"
                                    href="#"
                                    aria-selected={isSelected}
                                    aria-controls={`tabpanel-${tab.id}`}
                                    title={tab.label}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        setActive(tab.id);
                                    }}
                                >
                                    {tab.label}
                                </a>
                            </li>
                        );
                    })}
                </ul>
            </nav>
            <div className="tab-component__content">
                {tabs.map((tab) => {
                    const isSelected = tab.id === active;
                    return (
                        <div
                            key={tab.id}
                            id={`tabpanel-${tab.id}`}
                            className={`tab-component__tab ${isSelected ? "active" : ""}`}
                            role="tabpanel"
                            tabIndex={isSelected ? 0 : -1}
                            aria-labelledby={tab.id}
                        >
                            {panels[tab.id]}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
