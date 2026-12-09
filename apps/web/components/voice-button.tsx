import { SpeechInput } from "@/components/ai-elements/speech-input";

interface VoiceButtonProps {
	disabled?: boolean;
	value: string;
	onChange: (next: string) => void;
}

export function VoiceButton({ disabled, value, onChange }: VoiceButtonProps) {
	return (
		<SpeechInput
			size="icon-sm"
			variant="ghost"
			disabled={disabled}
			onTranscriptionChange={(text) => onChange(`${value} ${text}`.trim())}
		/>
	);
}