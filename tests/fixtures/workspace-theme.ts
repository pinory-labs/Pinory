import { buffer } from "node:stream/consumers";
import { crc32, deflateSync } from "node:zlib";
import { ZipFile } from "yazl";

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
  zip.addBuffer(Buffer.from(JSON.stringify(theme)), "theme.json");
  for (const [path, bytes] of files) zip.addBuffer(bytes, path);
  const archive = buffer(zip.outputStream);
  zip.end();
  return archive;
}
