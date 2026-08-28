import { useRef, useState } from "react";
import { RawSvg } from "./RawSvg";
import { iconMicOff, iconMicOn } from "../icons";
import { globalConfig } from "../config";

interface VoiceInputButtonProps {
    onVoiceInput: (value: string) => void;
}

// Ported from `chat-component/src/components/voice-input-button.ts`. Uses the
// browser SpeechRecognition API; renders nothing where it is unsupported.
export function VoiceInputButton({ onVoiceInput }: VoiceInputButtonProps) {
    const RecognitionSvc =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const [enableVoiceListening, setEnableVoiceListening] = useState(false);
    const recognitionRef = useRef<any>(null);

    if (!RecognitionSvc) return null;

    const initializeSpeechRecognition = () => {
        const recognition = new RecognitionSvc();
        recognition.continuous = true;
        recognition.lang = "en-US";
        recognition.onresult = (event: any) => {
            let input = "";
            for (const result of event.results) {
                input += `${result[0].transcript}`;
            }
            onVoiceInput(input);
        };
        recognition.addEventListener("error", (event: any) => {
            recognition.stop();
            // eslint-disable-next-line no-console
            console.log(
                `Speech recognition error detected: ${event.error} - ${event.message}`
            );
        });
        recognitionRef.current = recognition;
    };

    const handleVoiceInput = (event: React.MouseEvent) => {
        event.preventDefault();
        if (!recognitionRef.current) {
            initializeSpeechRecognition();
        }
        const recognition = recognitionRef.current;
        if (recognition) {
            const next = !enableVoiceListening;
            setEnableVoiceListening(next);
            if (next) recognition.start();
            else recognition.stop();
        }
    };

    return (
        <button
            className={`voice-input-button ${
                enableVoiceListening ? "recording" : "not-recording"
            }`}
            title={
                enableVoiceListening
                    ? globalConfig.CHAT_VOICE_REC_BUTTON_LABEL_TEXT
                    : globalConfig.CHAT_VOICE_BUTTON_LABEL_TEXT
            }
            onClick={handleVoiceInput}
        >
            <RawSvg svg={enableVoiceListening ? iconMicOn : iconMicOff} />
        </button>
    );
}
