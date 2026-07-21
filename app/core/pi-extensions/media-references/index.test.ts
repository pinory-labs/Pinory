import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { hydrateTransientImages, offloadImageBlocks } from "./index.ts";

test("persists only a project reference and hydrates the current request", () => {
  const cwd = mkdtempSync(join(tmpdir(), "piagentui-media-"));
  try {
    mkdirSync(join(cwd, "Attachments"), { recursive: true });
    writeFileSync(join(cwd, "Attachments", "input.png"), "source");
    const image = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
    const transient = new Map<string, typeof image>();

    const persisted = offloadImageBlocks([image], ["Attachments/input.png"], cwd, transient);
    assert.deepEqual(persisted, [{ type: "text", text: "![图片](<Attachments/input.png>)" }]);
    assert.equal(JSON.stringify(persisted).includes(image.data), false);

    const hydrated = hydrateTransientImages([{ role: "user", content: persisted }], transient);
    assert.equal(JSON.stringify(hydrated).includes(image.data), true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("caches image bytes when no stable project path exists", () => {
  const cwd = mkdtempSync(join(tmpdir(), "piagentui-media-"));
  try {
    const image = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
    const transient = new Map<string, typeof image>();
    const persisted = offloadImageBlocks([image], [], cwd, transient);
    const text = (persisted as Array<{ text: string }>)[0]?.text ?? "";

    assert.match(text, /^!\[图片\]\(<\.pi\/media-cache\/[a-f0-9]{24}\.png>\)$/);
    assert.equal(JSON.stringify(persisted).includes(image.data), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
