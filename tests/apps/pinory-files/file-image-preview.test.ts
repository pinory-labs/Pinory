import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileImageMetadata } from "../../../resources/apps/pinory-files/runtime/file-image-preview.ts";
import { fileImagePreviewMaxBytes } from "../../../resources/apps/pinory-files/shared/file-preview-policy.ts";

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
