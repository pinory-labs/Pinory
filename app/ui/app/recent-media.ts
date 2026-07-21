import type { ChatMessage } from "./types.ts";

export const recentMediaReferenceMaxTurns = 1;
export const recentMediaReferenceMaxItems = 8;

const recentMediaToolNames = new Set(["image_generate", "video_generate"]);

export function messageCanProvideRecentMedia(message: Pick<ChatMessage, "role" | "toolName">): boolean {
  if (message.role === "user" || message.role === "assistant") return true;
  return message.role === "tool" && recentMediaToolNames.has(message.toolName ?? "");
}
