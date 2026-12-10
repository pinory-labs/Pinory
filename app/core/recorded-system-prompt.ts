import { getSystemMessageText } from "@earendil-works/pi-ai";
import { getCurrentSystemMessage, type TranscriptMessages } from "@earendil-works/pi-ai/utils/transcript";

/** Null means no system message was recorded; an explicitly empty prompt is still a record. */
export function recordedSystemPrompt(messages: TranscriptMessages): string | null {
  const message = getCurrentSystemMessage(messages);
  return message ? getSystemMessageText(message) : null;
}
