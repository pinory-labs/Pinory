import { extname } from "node:path";
import { contentType, svgImageResponseHeaders } from "./http.ts";

export const mediaMimeTypes: Readonly<Record<string, string>> = {
  ".aac": "audio/aac", ".flac": "audio/flac", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".oga": "audio/ogg",
  ".ogg": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav", ".weba": "audio/webm",
  ".m4v": "video/mp4", ".mov": "video/quicktime", ".mp4": "video/mp4", ".ogv": "video/ogg",
  ".webm": "video/webm", ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function downloadMimeType(name: string, header: Buffer): string {
  return rasterMimeTypeFromHeader(header) ?? mediaMimeTypes[extname(name).toLowerCase()] ?? contentType(name);
}

export function fileDisposition(disposition: "attachment" | "inline", name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\;\r\n]/g, "_") || "download";
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function fileDownloadSafetyHeaders(mimeType: string) {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    // Keep the native PDF viewer available while sandboxing navigable web content.
    ...(mimeType === "application/pdf" ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'" }),
    ...svgImageResponseHeaders(mimeType),
  };
}

export function rasterMimeTypeFromHeader(data: Buffer): string | undefined {
  const bytes = (...values: number[]) => values.every((value, index) => data[index] === value);
  const ascii = (prefix: string, offset = 0) => data.toString("ascii", offset, offset + prefix.length) === prefix;
  if (bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (bytes(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii("GIF87a") || ascii("GIF89a")) return "image/gif";
  if (ascii("RIFF") && ascii("WEBP", 8)) return "image/webp";
  if (ascii("BM")) return "image/bmp";
  if (bytes(0x00, 0x00, 0x01, 0x00)) return "image/x-icon";
  if (data.length >= 12 && ascii("ftyp", 4) && /avif|avis/.test(data.toString("ascii", 8, 32))) return "image/avif";
}
