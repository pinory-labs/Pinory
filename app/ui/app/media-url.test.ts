import assert from "node:assert/strict";
import test from "node:test";
import { attachmentFileReference, attachmentImageUrl, mediaProjectRelativePath, resolveMediaUrl } from "./media-url.ts";

test("Linux project media uses the same relative download path as Windows", () => {
  for (const [path, root] of [["/data/default/Attachments/图片.png", "/data/default"], ["F:/Pinory/userdata/default/Attachments/图片.png", "f:/Pinory/userdata/default"], ["Attachments/图片.png", "/data/default"]]) {
    const url = new URL(resolveMediaUrl(path, "project", root), "http://localhost");
    assert.equal(url.pathname, "/api/attachments");
    assert.equal(url.searchParams.get("path"), "Attachments/图片.png");
  }
  assert.equal(mediaProjectRelativePath("/data/default/Attachments/video.mp4", "/data/default"), "Attachments/video.mp4");
});

test("only current-project attachment URLs take part in file associations, without reinterpreting their filenames", () => {
  const path="images/Test #1%2F final.png";
  assert.deepEqual(attachmentFileReference(attachmentImageUrl("p",path),"p","project-isolated"),{path,scope:"project"});
  const external=attachmentImageUrl("p","C:/Pictures/test.png","native");
  assert.equal(attachmentFileReference(external,"p","project-isolated"),undefined);
  assert.deepEqual(attachmentFileReference(external,"p","host-unrestricted"),{path:"C:/Pictures/test.png",scope:"native"});
  for(const src of [attachmentImageUrl("other",path),attachmentImageUrl("p","../test.png"),"data:image/png;base64,abc",
    "https://example.test"+attachmentImageUrl("p",path),"/api/apps/preview-resource/key/test.png"])
    assert.equal(attachmentFileReference(src,"p","host-unrestricted"),undefined);
});

test("media paths do not cross project boundaries or silently fall back to static URLs", () => {
  for (const path of ["/data/default-other/pic.png", "/Data/default/pic.png", "../pic.png", "%2e%2e%2fpic.png", "..%5Cpic.png", "F:/outside/pic.png"]) {
    assert.equal(resolveMediaUrl(path, "p", "/data/default"), "", path);
  }
  assert.equal(resolveMediaUrl("https://example.test/pic.png", "p", "/data/default"), "https://example.test/pic.png");
});

test("only the isolated execution namespace maps /workspace onto the project", () => {
  for (const root of ["C:/data/project", "/srv/project"]) {
    assert.equal(resolveMediaUrl("/workspace/reports/pic.png", "p", root, "project-isolated"), resolveMediaUrl("reports/pic.png", "p", root));
    assert.equal(resolveMediaUrl("/workspace/reports/pic.png", "p", root, "host-unrestricted"), "");
    for (const path of ["/workspace/../tmp/pic.png", "/workspace/%2fetc/pic.png", "/workspace/C:/tmp/pic.png", "/tmp/pic.png"]) {
      assert.equal(resolveMediaUrl(path, "p", root, "project-isolated"), "", path);
    }
  }
});
