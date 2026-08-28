// Ported from `chat-component/src/config/global-config.js`. These are the
// user-facing labels, default prompts and feature flags for the chat UI.

export const globalConfig = {
    // Is default prompts enabled?
    IS_DEFAULT_PROMPTS_ENABLED: false,
    DISPLAY_DEFAULT_PROMPTS_BUTTON: "Not sure what to ask? Try our suggestions!",
    CHAT_BUTTON_LABEL_TEXT: "Ask Support",
    CHAT_CANCEL_BUTTON_LABEL_TEXT: "Cancel Generation",
    CHAT_VOICE_BUTTON_LABEL_TEXT: "Voice input",
    CHAT_VOICE_REC_BUTTON_LABEL_TEXT: "Listening to voice input",
    CHAT_INPUT_PLACEHOLDER:
        'Type your question, eg. "What are the signs of heart failure in infants?"',
    USER_IS_BOT: "oexcelerate Workflow",
    RESET_BUTTON_LABEL_TEXT: "X",
    RESET_BUTTON_TITLE_TEXT: "Reset current question",
    RESET_CHAT_BUTTON_TITLE: "Reset chat",
    // Copy response to clipboard
    COPY_RESPONSE_BUTTON_LABEL_TEXT: "Copy Response",
    COPIED_SUCCESSFULLY_MESSAGE: "Response copied!",
    // Follow up questions text
    FOLLOW_UP_QUESTIONS_LABEL_TEXT: "You can also ask...",
    SHOW_THOUGH_PROCESS_BUTTON_LABEL_TEXT: "Show thought process",
    HIDE_THOUGH_PROCESS_BUTTON_LABEL_TEXT: "Hide thought process",
    LOADING_INDICATOR_TEXT: "Please wait. We are searching and generating an answer...",
    LOADING_TEXT: "Loading...",
    // API ERROR HANDLING IN UI
    API_ERROR_MESSAGE: "Sorry, we are having some problems. Please try again later.",
    INVALID_REQUEST_ERROR:
        "Unable to generate answer for this query. Please modify your question and try again.",
    // Config pertaining the response format
    THOUGHT_PROCESS_LABEL: "Thought Process",
    SUPPORT_CONTEXT_LABEL: "Support Context",
    CITATIONS_LABEL: "Learn More:",
    CITATIONS_TAB_LABEL: "Citations",
    // Custom Branding
    IS_CUSTOM_BRANDING: true,
    BRANDING_URL: "#",
    BRANDING_LOGO_ALT: "Brand Logo",
    BRANDING_HEADLINE: "Welcome to the oexcelerate Workflow Assistant",
};

export const teaserListTexts = {
    TEASER_CTA_LABEL: "Ask now",
    HEADING_CHAT: "Chat with our oexcelerate workflow assistant",
    HEADING_ASK: "Ask a oexcelerate question",
    DEFAULT_PROMPTS: [
        {
            description:
                "What is the first-line treatment for a 3-year-old with acute otitis media?",
        },
        {
            description: "Recommended maintenance IV fluid rate for a 12 kg toddler?",
        },
        {
            description: "How should I manage a febrile seizure in an 18-month-old?",
        },
    ],
};

export const NEXT_QUESTION_INDICATOR = "Next Questions:";
