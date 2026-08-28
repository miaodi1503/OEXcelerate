import { RawSvg } from "./RawSvg";
import { iconQuestion } from "../icons";
import type { ChatThreadEntry } from "../types";

interface FollowUpQuestionsProps {
    entry: ChatThreadEntry;
    onInput: (value: string) => void;
}

// Ported from `chat-component/src/components/follow-up-questions.ts`.
export function FollowUpQuestions({ entry, onInput }: FollowUpQuestionsProps) {
    const followupQuestions = entry.followupQuestions;
    if (!followupQuestions || followupQuestions.length === 0) return null;

    return (
        <div className="items__listWrapper">
            <RawSvg svg={iconQuestion} />
            <ul className="items__list followup">
                {followupQuestions.map((followupQuestion, index) => (
                    <li className="items__listItem--followup" key={`${followupQuestion}-${index}`}>
                        <a
                            className="items__link"
                            href="#"
                            data-testid="followUpQuestion"
                            onClick={(event) => {
                                event.preventDefault();
                                onInput(followupQuestion);
                            }}
                        >
                            {followupQuestion}
                        </a>
                    </li>
                ))}
            </ul>
        </div>
    );
}
