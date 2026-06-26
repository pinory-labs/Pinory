export function chunkText(text: string, chunkChars: number, chunkOverlap: number): string[] {
  const maxChars = Math.max(300, chunkChars);
  const overlap = Math.max(0, Math.min(chunkOverlap, Math.floor(maxChars / 2)));
  const chunks: string[] = [];
  const paragraphs = text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  let current = "";

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) {
        chunks.push(current.trim());
        current = overlapText(current, overlap);
      }
      for (const part of splitLongText(paragraph, maxChars, overlap)) {
        chunks.push(part);
      }
      current = "";
      continue;
    }

    const next = current ? `${current}\n\n${paragraph}` : paragraph;
    if (next.length <= maxChars) {
      current = next;
      continue;
    }
    if (current) chunks.push(current.trim());
    current = [overlapText(current, overlap), paragraph].filter(Boolean).join("\n\n");
    if (current.length > maxChars) {
      chunks.push(paragraph);
      current = "";
    }
  }

  if (current.trim()) chunks.push(current.trim());
  return chunks.filter((chunk) => chunk.trim().length > 0);
}

function splitLongText(text: string, maxChars: number, overlap: number): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(text.length, start + maxChars);
    const slice = text.slice(start, end).trim();
    if (slice) chunks.push(slice);
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

function overlapText(text: string, overlap: number): string {
  if (!text || overlap <= 0) return "";
  return text.slice(-overlap).trim();
}
