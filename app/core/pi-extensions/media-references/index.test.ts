import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { hydrateTransientImages, offloadImageBlocks, restoreContextImages } from "./index.ts";

test("persists only a project reference and hydrates the current request", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-media-"));
  try {
    mkdirSync(join(cwd, "Attachments"), { recursive: true });
    writeFileSync(join(cwd, "Attachments", "input.png"), "source");
    const image = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
    const transient = new Map<string, typeof image>();

    const persisted = offloadImageBlocks([image], cwd, transient);
    assert.match(JSON.stringify(persisted), /\.pi\/media-cache\/[a-f0-9]{24}\.png/);
    assert.equal(JSON.stringify(persisted).includes(image.data), false);

    const hydrated = hydrateTransientImages([{ role: "user", content: persisted }], transient);
    assert.equal(JSON.stringify(hydrated).includes(image.data), true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("caches image bytes when no stable project path exists", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-media-"));
  try {
    const image = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
    const transient = new Map<string, typeof image>();
    const persisted = offloadImageBlocks([image], cwd, transient);
    const text = (persisted as Array<{ text: string }>)[0]?.text ?? "";

    assert.match(text, /^!\[图片\]\(<\.pi\/media-cache\/[a-f0-9]{24}\.png>\)$/);
    assert.equal(JSON.stringify(persisted).includes(image.data), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("distinct equal-length images with the same prefix survive four rounds and a cold reopen", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-media-retain-"));
  try {
    const image = (tail: string) => ({ type: "image" as const, mimeType: "image/png", data: Buffer.from("same-header".repeat(10) + tail).toString("base64") });
    const images = [image("red!"), image("blue")], memory = new Map<string, typeof images[0]>();
    assert.equal(images[0]!.data.length, images[1]!.data.length);
    assert.equal(images[0]!.data.slice(0, 32), images[1]!.data.slice(0, 32));
    const messages = [{ role: "user", content: offloadImageBlocks(images, cwd, memory) }];
    for (let round = 0; round < 4; round++) {
      if (round === 2) memory.clear();
      restoreContextImages(messages, memory, cwd);
      const restored = hydrateTransientImages(messages, memory) as any[];
      assert.deepEqual(restored[0].content.filter((item: any) => item.type === "image"), images);
    }
    const path = [...memory.keys()][0]!;
    writeFileSync(join(cwd, path), "tampered"); memory.clear();
    restoreContextImages(messages, memory, cwd); assert.equal(memory.size, 1);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test("image projection keeps the most recent 32 while original references remain intact", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-media-limit-"));
  try {
    const memory = new Map(), messages = Array.from({ length: 35 }, (_, i) => ({ role: "user",
      content: offloadImageBlocks([{ type: "image", mimeType: "image/png", data: Buffer.from(`image-${i}`).toString("base64") }], cwd, memory) }));
    restoreContextImages(messages, memory, cwd); assert.equal(memory.size, 32);
    const restored = hydrateTransientImages(messages, memory) as any[];
    assert.equal(restored[0].content.length, 1); assert.equal(restored[34].content.length, 2);
    assert.equal(messages[34]!.content instanceof Array && messages[34]!.content.length, 1);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
