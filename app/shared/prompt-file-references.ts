export const promptFilePattern = /<file\s+name="([^"]*)"[^>]*>[\s\S]*?<\/file>/g;

export function unescapeXmlAttribute(value: string): string {
  return value.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function inlineFileReferences(text: string): string[] {
  return Array.from(text.matchAll(inlineReferencePattern()), match => match[1]!.trim()).filter(Boolean);
}

const inlineReferencePattern = () => /(?:^|\r?\n)[^\S\r\n]*@([^\r\n]+)/g;

/** Split the same composer notation used by Agent and file Apps. */
export function splitInlineFileReferences(text: string) {
  const paths: string[] = [];
  const message = text.replace(inlineReferencePattern(), (line, path: string) => {
    if (!path.trim()) return line;
    paths.push(path.trim());
    return "";
  }).trim();
  return { message, paths };
}

export function promptFileReferencePaths(text: string): string[] {
  const paths: string[] = [];
  const plainText = text.replace(promptFilePattern, (_match, name: string) => {
    paths.push(unescapeXmlAttribute(name));
    return "";
  });
  return [...paths, ...inlineFileReferences(plainText)];
}
