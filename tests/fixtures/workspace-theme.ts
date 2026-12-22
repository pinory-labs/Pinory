import { buffer } from "node:stream/consumers";
import { crc32, deflateSync } from "node:zlib";
import { ZipFile } from "yazl";
import { workspaceThemeDocuments, type WorkspaceTheme } from "../../resources/extension-runtime/workspace-theme.ts";

export const testFrontend = {sdk:1 as const, html:"index.html", script:"main.js"};
export function pageFiles():[string,Buffer][] {
  return [["index.html",Buffer.from('<main data-pinory-view="conversation" style="height:100vh"></main>')],
    ["main.js",Buffer.from("window.pinory.ready()")]];
}
export function pageZip(theme:unknown,files: [string,Buffer][] = [],manifest?:unknown){
  return themeZip(theme,[...pageFiles(),...files],manifest);
}

export function pngChunk(kind: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(kind, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

export function wallpaperPng(rgb: [number, number, number]) {
  const header = Buffer.from("00000001000000010802000000", "hex");
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.from([0, ...rgb]))), pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function themeZip(theme: unknown, files: ReadonlyArray<readonly [path: string, bytes: Buffer]> = [], manifest?: unknown) {
  const zip = new ZipFile();
  if (manifest) zip.addBuffer(Buffer.from(JSON.stringify(manifest)), "pinory-package.json");
  if ((theme as WorkspaceTheme)?.localization?.catalogs && !files.some(([path]) => path.startsWith("locales/"))) {
    for (const [path, text] of workspaceThemeDocuments(theme as WorkspaceTheme)) zip.addBuffer(Buffer.from(text), path);
  } else zip.addBuffer(Buffer.from(JSON.stringify(theme)), "theme.json");
  for (const [path, bytes] of files) zip.addBuffer(bytes, path);
  const archive = buffer(zip.outputStream);
  zip.end();
  return archive;
}
