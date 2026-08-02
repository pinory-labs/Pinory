const skillBlockPattern = /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/;

export function compactSkillInvocationText(text: string): string {
  const match = text.match(skillBlockPattern);
  if (!match) return text;
  const label = `Skill · ${match[1]}`;
  const userText = match[2]?.trim();
  return userText ? `${label}\n\n${userText}` : label;
}

export function compactSkillInvocationContent(content: unknown): unknown {
  if (typeof content === "string") return compactSkillInvocationText(content);
  if (!Array.isArray(content)) return content;
  let changed = false;
  const next = content.map((block) => {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") return block;
    const text = compactSkillInvocationText(block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? next : content;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
