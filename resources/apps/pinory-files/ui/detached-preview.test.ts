import assert from "node:assert/strict";
import test from "node:test";
import { hasDetachedPreview } from "./detached-preview.ts";

const file = (name: string, path = name) => ({ name, path, type: "file" as const });

test("read-only formats use the detached renderer while logical references stay with their handlers", () => {
  for (const name of ["photo.webp", "clip.mp4", "index.html", "notes.txt", "README.md", "settings.json", "data.csv", "server.log", "manual.pdf", "guide.docx", "Dockerfile", ".env.local"])
    assert.equal(hasDetachedPreview(file(name)), true, name);
  assert.equal(hasDetachedPreview(file("image.png", "pinory-data://theme/settings.json")), false);
  assert.equal(hasDetachedPreview({ ...file("folder"), type: "folder" }), false);
  assert.equal(hasDetachedPreview(file("archive.zip")), false);
});
