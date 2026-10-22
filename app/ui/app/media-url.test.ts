import assert from "node:assert/strict";
import test from "node:test";
import { mediaProjectRelativePath, resolveMediaUrl } from "./media-url.ts";

test("Linux project media uses the same relative download path as Windows", () => {
  for (const [path, root] of [["/data/default/Attachments/图片.png", "/data/default"], ["F:/Pinory/userdata/default/Attachments/图片.png", "f:/Pinory/userdata/default"], ["Attachments/图片.png", "/data/default"]]) {
    const url = new URL(resolveMediaUrl(path, "project", root), "http://localhost");
    assert.equal(url.pathname, "/api/attachments");
    assert.equal(url.searchParams.get("path"), "Attachments/图片.png");
  }
  assert.equal(mediaProjectRelativePath("/data/default/Attachments/video.mp4", "/data/default"), "Attachments/video.mp4");
});

test("media paths do not cross project boundaries or silently fall back to static URLs", () => {
  for (const path of ["/data/default-other/pic.png", "/Data/default/pic.png", "../pic.png", "%2e%2e%2fpic.png", "..%5Cpic.png", "F:/outside/pic.png"]) {
    assert.equal(resolveMediaUrl(path, "p", "/data/default"), "", path);
  }
  assert.equal(resolveMediaUrl("https://example.test/pic.png", "p", "/data/default"), "https://example.test/pic.png");
});
