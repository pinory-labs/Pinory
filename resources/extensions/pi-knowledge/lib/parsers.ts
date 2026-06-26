import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { SourceFile } from "./types.ts";

export type ParsedDocument = {
  text: string;
  sha1: string;
  title: string;
};

export async function parseSourceFile(file: SourceFile): Promise<ParsedDocument | undefined> {
  const buffer = await readFile(file.path);
  const sha1 = createHash("sha1").update(buffer).digest("hex");
  const rawText = buffer.toString("utf8");
  const text = normalizeText(parseByExtension(rawText, file.extension));
  if (!text) return undefined;
  return {
    text,
    sha1,
    title: extractTitle(text, file.path)
  };
}

function parseByExtension(text: string, extension: string): string {
  if (extension === ".html" || extension === ".htm") return htmlToText(text);
  return text;
}

function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function normalizeText(text: string): string {
  return text
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

function extractTitle(text: string, path: string): string {
  const heading = text.split("\n").find((line) => /^#{1,3}\s+\S/.test(line.trim()));
  if (heading) return heading.replace(/^#{1,3}\s+/, "").trim().slice(0, 120);
  const firstLine = text.split("\n").find((line) => line.trim().length > 0);
  if (firstLine && firstLine.length <= 80) return firstLine.trim();
  const name = basename(path, extname(path));
  return name || basename(path);
}
