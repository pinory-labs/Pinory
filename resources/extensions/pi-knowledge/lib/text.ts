export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.toLowerCase().matchAll(/\p{Script=Han}+|[a-z0-9_]+/gu)) {
    const value = match[0];
    if (/^\p{Script=Han}+$/u.test(value)) {
      if (value.length === 1) {
        tokens.push(value);
        continue;
      }
      for (let i = 0; i < value.length - 1; i++) {
        tokens.push(value.slice(i, i + 2));
      }
      continue;
    }
    if (value.length >= 2) tokens.push(value);
  }
  return tokens;
}

export function countTerms(tokens: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const token of tokens) {
    counts[token] = (counts[token] ?? 0) + 1;
  }
  return counts;
}

export function truncateText(text: string, maxChars: number): string {
  const normalized = text.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}\n...`;
}

export function formatNumber(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString("zh-CN") : "0";
}
