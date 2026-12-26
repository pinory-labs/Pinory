import MarkdownIt from "markdown-it";
import { chatPathMatches } from "./chat-path-matches.ts";
import { isChatFileHref } from "../../shared/chat-file-link.ts";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
markdown.linkify.add("//", null);
const normalize = markdown.normalizeLink;
markdown.normalizeLink = href => normalize(/^[a-z]:[\\/]/i.test(href) ? href.replaceAll("\\", "/") : href);
const external = /^(?:https?:\/\/|mailto:|tel:)/i;
markdown.validateLink = href => external.test(href) || href.startsWith("#") || isChatFileHref(href);

// Only the host can open a server file. Render a real action instead of an anchor with a fake URL.
markdown.renderer.rules.link_open = (tokens, index, _options, env) => {
  const href = tokens[index]!.attrGet("href") ?? "";
  const escaped = markdown.utils.escapeHtml(href);
  if (external.test(href)) {
    env.linkEnd = "</a>";
    return `<a class="message-file-link" href="${escaped}" target="_blank" rel="noopener noreferrer">`;
  }
  if (env.files && href && !href.startsWith("#")) {
    env.linkEnd = "</button>";
    return `<button type="button" class="message-file-link" data-chat-file="${escaped}">`;
  }
  env.linkEnd = "</span>";
  return "<span>";
};
markdown.renderer.rules.link_close = (_tokens, _index, _options, env) => env.linkEnd;
// Media is displayed by the conversation's authorized attachment viewer.
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index]!.content);

// Composer references occupy a line. Parse them before Markdown punctuation
// can split literal filenames (spaces, brackets, percent signs, etc.).
markdown.inline.ruler.before("escape", "pinory_file_reference", (state, silent) => {
  const start = state.pos;
  if (!state.env?.files || state.src[start] !== "@" || (start > 0 && state.src[start - 1] !== "\n")) return false;
  const newline = state.src.indexOf("\n", start);
  const end = newline < 0 ? state.posMax : Math.min(newline, state.posMax);
  const path = state.src.slice(start + 1, end).trim();
  if (!path || !isChatFileHref(path)) return false;
  if (!silent) {
    const open = state.push("link_open", "a", 1);
    open.attrSet("href", "@" + path);
    state.push("text", "", 0).content = "@" + path;
    state.push("link_close", "a", -1);
  }
  state.pos = end;
  return true;
});

markdown.core.ruler.after("linkify", "pinory_file_paths", state => {
  if (!state.env?.files) return;
  for (const block of state.tokens) {
    if (!block.children) continue;
    let linked = false;
    block.children = block.children.flatMap(token => {
      if (token.type === "link_open") linked = true;
      if (token.type === "link_close") linked = false;
      if (linked || (token.type !== "text" && token.type !== "code_inline")) return [token];
      const matches = chatPathMatches(token.content, token.type === "code_inline");
      if (!matches.length) return [token];
      const parts = [];
      const literal = (content: string) => Object.assign(new state.Token(token.type, token.tag, 0), { content });
      let cursor = 0;
      for (const { index, path } of matches) {
        if (cursor < index) parts.push(literal(token.content.slice(cursor, index)));
        const open = new state.Token("link_open", "a", 1);
        const value = path.replaceAll("\\", "/");
        // Bare path tokens are literal; only explicit Markdown destinations are encoded.
        open.attrSet("href", value.startsWith("@") ? `./${value}` : value);
        parts.push(open, literal(path), new state.Token("link_close", "a", -1));
        cursor = index + path.length;
      }
      if (cursor < token.content.length) parts.push(literal(token.content.slice(cursor)));
      return parts;
    });
  }
});

export function renderChatMarkdown(source: string, files: boolean) {
  return markdown.render(source, { files });
}

export function chatMarkdownImages(source: string) {
  const images: {url: string; standaloneLine?: number}[] = [];
  const lines = source.split("\n");
  for (const block of markdown.parse(source, {})) {
    if (block.type !== "inline" || !block.children || !block.map) continue;
    let line = block.map[0];
    for (const [i, token] of block.children.entries()) {
      if (token.type === "softbreak" || token.type === "hardbreak") { line++; continue; }
      if (token.type !== "image") continue;
      const url = markdown.normalizeLinkText(token.attrGet("src") ?? "");
      const separate = (index: number) => !block.children?.[index] || ["softbreak", "hardbreak"].includes(block.children[index]!.type);
      const standalone = separate(i - 1) && separate(i + 1) && lines[line]?.trimStart().startsWith("![");
      images.push({ url, standaloneLine: standalone ? line : undefined });
    }
  }
  return images;
}
