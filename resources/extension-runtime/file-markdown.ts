import MarkdownIt from "markdown-it";
import { resolveFileLink } from "./file-links.ts";

/** Render local references as host-handled links, not browser filesystem URLs. */
export function renderFileMarkdown(content: string, options: {
  projectPath: string; documentPath: string; fileUrl: (path: string) => string;
}): string {
  const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
  const valid = markdown.validateLink.bind(markdown);
  markdown.validateLink = href => valid(href) || /^(?:file:\/\/|[a-z]:[\\/])/i.test(href);
  const linkOpen = markdown.renderer.rules.link_open ?? ((tokens, index, opts, _env, self) => self.renderToken(tokens, index, opts));
  markdown.renderer.rules.link_open = (tokens, index, opts, env, self) => {
    const token = tokens[index]!, href = token.attrGet("href") ?? "";
    token.attrSet("data-file-link", href);
    token.attrSet("href", "#");
    return linkOpen(tokens, index, opts, env, self);
  };
  const image = markdown.renderer.rules.image!;
  markdown.renderer.rules.image = (tokens, index, opts, env, self) => {
    const token = tokens[index]!, link = resolveFileLink(token.attrGet("src") ?? "", options.projectPath, options.documentPath);
    token.attrSet("src", link.kind === "file" ? options.fileUrl(link.path) : link.kind === "external" && /^https?:/i.test(link.url) ? link.url : "");
    token.attrSet("loading", "lazy");
    return image(tokens, index, opts, env, self);
  };
  const slugs = new Map<string, number>();
  markdown.renderer.rules.heading_open = (tokens, index, opts, _env, self) => {
    const label = tokens[index + 1]?.content ?? "";
    const base = label.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const count = slugs.get(base) ?? 0; slugs.set(base, count + 1);
    tokens[index]!.attrSet("id", count ? `${base}-${count}` : base);
    return self.renderToken(tokens, index, opts);
  };
  return markdown.render(content);
}
