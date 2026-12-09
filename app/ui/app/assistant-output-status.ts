export function assistantOutputStatus(
  lastBlockType: string | undefined,
  hasText: boolean
): "thinkingInProgress" | "assistantGenerating" | null {
  if (lastBlockType === "thinking") return "thinkingInProgress";
  if (hasText) return "assistantGenerating";
  return null;
}
