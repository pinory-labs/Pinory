import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileImageMetadata } from "../../../resources/apps/pinory-files/runtime/file-image-preview.ts";
import { fileImagePreviewMaxBytes } from "../../../resources/apps/pinory-files/shared/file-preview-policy.ts";
import { svgImagePreviewMaxBytes } from "../../../resources/extension-runtime/browser-image-formats.ts";

test("image headers prevent compressed large images from reaching the browser decoder", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-image-preview-"));
  try {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    const image = join(root, "image.png");
    writeFileSync(image, png);
    assert.deepEqual(await readFileImageMetadata(image, png.length), { width: 1, height: 1, imagePreviewBlocked: false });

    // Only metadata is needed to reject this tiny input; no huge pixel buffer is allocated.
    png.writeUInt32BE(8000, 16); png.writeUInt32BE(8000, 20);
    writeFileSync(image, png);
    const huge = await readFileImageMetadata(image, png.length);
    assert.equal(huge.width, 8000); assert.equal(huge.height, 8000);
    assert.equal(huge.imagePreviewBlocked, true);

    png.writeUInt32BE(10000, 16); png.writeUInt32BE(1, 20);
    writeFileSync(image, png);
    assert.equal((await readFileImageMetadata(image, png.length)).imagePreviewBlocked, true, "long single dimensions are bounded too");

    writeFileSync(image, Buffer.alloc(300 * 1024));
    assert.equal((await readFileImageMetadata(image, 300 * 1024)).imagePreviewBlocked, true, "unknown dimensions never decode");
    assert.equal((await readFileImageMetadata(join(root, "missing"), fileImagePreviewMaxBytes + 1)).imagePreviewBlocked, true, "oversized files are rejected before opening");
    assert.equal((await readFileImageMetadata(join(root, "missing"), 100)).imagePreviewBlocked, true, "read failures preserve a download-only preview");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("viewBox-only SVG does not need raster dimensions and ICO uses its image directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-image-formats-"));
  try {
    const svg = join(root, "figure.SVG");
    const vector = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16"/>';
    writeFileSync(svg, vector);
    assert.deepEqual(await readFileImageMetadata(svg, Buffer.byteLength(vector)), { imagePreviewBlocked: false });
    assert.deepEqual(await readFileImageMetadata(svg, svgImagePreviewMaxBytes + 1), { imagePreviewBlocked: true });

    const ico = join(root, "icons.ico");
    const directory = Buffer.alloc(6 + 2 * 16);
    directory.writeUInt16LE(1, 2);
    directory.writeUInt16LE(2, 4);
    directory.set([16, 16], 6);
    directory.set([0, 64], 22); // A width of zero represents 256 pixels.
    writeFileSync(ico, directory);
    assert.deepEqual(await readFileImageMetadata(ico, directory.length), { width: 256, height: 64, imagePreviewBlocked: false });
    assert.equal((await readFileImageMetadata(ico, 6)).imagePreviewBlocked, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("AVIF metadata stays readable when the header ends inside a large media box", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-avif-header-"));
  try {
    function box(type: string, ...parts: Buffer[]) {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(8 + parts.reduce((length, part) => length + part.length, 0));
      header.write(type, 4, "ascii");
      return Buffer.concat([header, ...parts]);
    }
    const path = join(root, "picture.avif");
    const dimensions = Buffer.alloc(12);
    dimensions.writeUInt32BE(640, 4);
    dimensions.writeUInt32BE(480, 8);
    const image = Buffer.concat([
      box("ftyp", Buffer.from("avif"), Buffer.alloc(4)),
      box("meta", Buffer.alloc(4), box("iprp", box("ipco", box("ispe", dimensions)))),
      box("mdat", Buffer.alloc(300 * 1024))
    ]);
    writeFileSync(path, image);
    assert.deepEqual(await readFileImageMetadata(path, image.length), { width: 640, height: 480, imagePreviewBlocked: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
