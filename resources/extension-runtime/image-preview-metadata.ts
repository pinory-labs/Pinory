import { browserImageMimeTypes } from "./browser-image-formats.ts";

export const imagePreviewHeaderBytes = 256 * 1024;

export async function probeRasterPreviewHeader(header: Buffer, mimeType: string) {
  if (mimeType === browserImageMimeTypes.ico) return probeIconDirectory(header);
  const { readImageProbeFromHeader } = await import("rastermill");
  const probe = readImageProbeFromHeader(mimeType === browserImageMimeTypes.avif ? completeAvifBoxes(header) : header);
  if (probe && `image/${probe.format}` === mimeType) return { width: probe.width, height: probe.height };
}

// The bounded prefix can end inside the AVIF media payload. Rastermill needs
// complete top-level boxes to use dimensions from the preceding metadata box.
function completeAvifBoxes(header: Buffer): Buffer {
  let offset = 0;
  while (offset + 8 <= header.length) {
    const shortSize = header.readUInt32BE(offset);
    const boxHeader = shortSize === 1 ? 16 : 8;
    if (offset + boxHeader > header.length || shortSize === 0) break;
    const size = shortSize === 1 ? Number(header.readBigUInt64BE(offset + 8)) : shortSize;
    if (size < boxHeader || size > header.length - offset) break;
    offset += size;
  }
  return header.subarray(0, offset);
}

function probeIconDirectory(header: Buffer) {
  if (header.length < 6 || header.readUInt32LE(0) !== 0x00010000) return;
  const count = header.readUInt16LE(4);
  if (!count || header.length < 6 + count * 16) return;
  let width = 0, height = 0;
  for (let offset = 6; offset < 6 + count * 16; offset += 16) {
    width = Math.max(width, header[offset] || 256);
    height = Math.max(height, header[offset + 1] || 256);
  }
  return { width, height };
}
