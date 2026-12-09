// Bare names are ambiguous with domains and API identifiers. Require either a
// directory or a recognizable filename. Explicit Markdown links have no such restriction.
const knownExtension = /^(?:astro|bash|[ch](?:pp|c)?|cfg|conf|cs|css|csv|diff|fish|go|html?|ini|java|[cm]?[jt]sx?|json[cl]?|kt|kts|less|lock|log|markdown|mdx?|patch|plist|proto|py|rb|rs|s[ac]ss|sh|sql|svelte|swift|toml|txt|vue|xml|ya?ml|zsh|ps1|pdf|png|jpe?g|gif|svg|webp|docx?|xlsx?|pptx?|zip)$/i;
const segment = /^[\p{L}\p{M}\p{N}_.@+-]+$/u;
const quotedSegment = /^[\p{L}\p{M}\p{N}_.@+() -]+$/u;
const domain = /^(?:[\p{L}\p{M}\p{N}-]+\.)+(?:[\p{L}\p{M}]{2,}|xn--[\da-z-]+)$/iu;
const position = /(?::\d+(?:[-:]\d+)?|#L\d+(?:C\d+)?(?:-L?\d+)?)$/i;
function isPath(value: string, quoted: boolean) {
  if (!value || value.length > 4096 || /^[\\/]{2}/.test(value)) return false;
  const path = value.replace(position, "");
  const prefix = /^(?:[a-z]:[\\/]|\.{1,2}[\\/]|\/)/i.exec(path);
  const parts = path.slice(prefix?.[0].length ?? 0).split(/[\\/]/);
  if (parts.some(part => !(quoted ? quotedSegment : segment).test(part))) return false;
  if (!prefix && (/\s/.test(parts[0]!) || parts.length > 1 && domain.test(parts[0]!))) return false;
  const name = parts.at(-1)!;
  if (/^(?:readme|license|makefile|dockerfile)$/i.test(name)) return true;
  const ext = /\.([a-z][a-z\d]{0,15})$/i.exec(name)?.[1];
  return !!ext && (!!prefix || knownExtension.test(ext) || parts.length === 1 && value !== path);
}
export function chatPathMatches(text: string, code: boolean): {index:number;path:string}[] {
  if (code) {
    // An entire code span can quote a path with spaces, but not a shell command.
    return isPath(text,true) ? [{index:0,path:text}] : [];
  }
  const matches = [];
  for (const m of text.matchAll(/(?:^|[\s（【“‘「《，。；：、(\["'])([^\s()[\]{}<>"'“”‘’「」《》【】（），。；：、!?;,]+)/gu)) {
    const path = m[1]!.replace(/\.+$/, "");
    if (isPath(path,false)) matches.push({index:m.index! + m[0].length - m[1]!.length,path});
  }
  return matches;
}
