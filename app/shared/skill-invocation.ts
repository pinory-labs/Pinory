const skillBlockPrefixPattern = /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n|$)/;

export function compactSkillInvocationText(text: string): string {
  const skillNames: string[] = [];
  let remaining = text;
  while (remaining.startsWith("<skill ")) {
    const match = remaining.match(skillBlockPrefixPattern);
    if (!match) break;
    skillNames.push(match[1] ?? "");
    remaining = remaining.slice(match[0].length);
  }
  if (skillNames.length === 0) return text;
  const label = skillNames.map((name) => `Skill · ${name}`).join(" + ");
  const userText = remaining.trim();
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
