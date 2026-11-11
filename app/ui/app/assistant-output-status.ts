export function assistantOutputStatus(
  lastBlockType: string | undefined,
  hasText: boolean
): string | null {
  if (lastBlockType === "thinking") return "思考中";
  if (hasText) return "正在生成";
  return null;
}
