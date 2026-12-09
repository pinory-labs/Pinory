import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { SessionImages } from "./index.ts";
import { sessionImagePreview } from "../../../shared/session-image-reference.ts";

function fixture(t: TestContext): string {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-session-images-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}
function image(text: string) {
  return { type: "image", mimeType: "image/png", data: Buffer.from(text).toString("base64") };
}

test("cold replay never substitutes a file that has been edited, deleted or redirected", async t => {
  const cwd = fixture(t), other = fixture(t);
  mkdirSync(join(cwd, "images"));
  const path = join(cwd, "images", "diagram.png");
  const block = image("original");
  writeFileSync(path, "original");
  const read = { role: "toolResult", toolName: "read", details: { file: { scope: "project", path: "images/diagram.png" } }, content: [block] };
  const active = new SessionImages();
  const content = await active.record(cwd, read);
  const history = [{ ...read, content }];
  assert.deepEqual(sessionImagePreview(content[0]), { type: "image", source: { type: "url", url: "images/diagram.png" } });
  assert.deepEqual(await new SessionImages().forRequest(cwd, history, true), [read]);

  writeFileSync(path, "modified");
  assert.deepEqual(await active.forRequest(cwd, history, true), [read], "don't change the prefix of an active conversation");
  const fallback = [{ ...read, content: [{ type: "text", text: "图片文件：images/diagram.png" }] }];
  const cold = new SessionImages();
  assert.deepEqual(await cold.forRequest(cwd, history, true), fallback);
  rmSync(path);
  assert.deepEqual(await cold.forRequest(cwd, history, true), fallback);
  writeFileSync(join(other, "diagram.png"), "original");
  rmSync(join(cwd, "images"), { recursive: true });
  symlinkSync(other, join(cwd, "images"), process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual(await new SessionImages().forRequest(cwd, history, true), fallback);
  assert.equal(existsSync(join(cwd, ".pi")), false);
});

test("only the recent bounded set of temporary images is sent, without touching disk", async t => {
  const cwd = fixture(t);
  const session = new SessionImages();
  const history = [];
  const expected = [];
  for (let i = 0; i < 33; i++) {
    const img = image(`the same long prefix ${i.toString().padStart(2, "0")}`);
    const content = [{ type: "text", text: "tool metadata" }, img];
    history.push({ role: "toolResult", content: await session.record(cwd, { role: "toolResult", content }) });
    expected.push(img);
    assert.doesNotMatch(JSON.stringify(history[i]), new RegExp(img.data));
  }
  const imagesIn = (messages: any[]) => messages.flatMap(message => message.content.filter((block: any) => block.type === "image"));
  assert.deepEqual(imagesIn(await session.forRequest(cwd, history, false)), []);
  assert.deepEqual(imagesIn(await session.forRequest(cwd, history, true)), expected.slice(1));
  assert.deepEqual(imagesIn(await session.forRequest(cwd, history, true)), expected.slice(1));
  assert.deepEqual(imagesIn(await new SessionImages().forRequest(cwd, history, true)), []);
  assert.equal(existsSync(join(cwd, ".pi")), false);
});
