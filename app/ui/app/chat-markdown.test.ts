import test from "node:test";
import assert from "node:assert/strict";
import { renderChatMarkdown } from "./chat-markdown.ts";
import { chatFileLink } from "../../shared/chat-file-link.ts";
import { createSharedFileReference } from "../../../resources/extension-runtime/file-references.mjs";

test("composer references keep the literal name and the original folder identity", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const name = "\u6296\u97f3\u5f85\u53d1\u8d27 [2] #%20.xlsx";
  const local = `Attachments/${name}`, shared = createSharedFileReference(id, local);
  const source = `See these files\n@${local}\n@${shared}`;
  const html = renderChatMarkdown(source, true);
  assert.equal(html.match(/data-chat-file=/g)?.length, 2);
  assert.ok(html.includes(`data-chat-file="@${local}"`));
  assert.ok(html.includes(`data-chat-file="@${shared}"`));
  for (const path of [local, shared]) {
    const link = chatFileLink(`@${path}`, "/data/project", "project-isolated");
    assert.equal(link.kind, "file");
    assert.equal(link.path, path);
  }
  assert.doesNotMatch(renderChatMarkdown(`\`\`\`\n@${local}\n\`\`\``, true), /data-chat-file=/);
});

test("authored links, bare paths and inline paths share file actions; fenced examples and URLs do not", () => {
  const source = 'See dist/site.css, `E:\\sample\\index.html` and `https://example.com`.\n\n' +
    '```md\n[example](report.html)\n```\n\n[中文首页][home] and https://example.com\n\n[home]: <E:/demo (1)/zh-CN/index.html>';
  const html = renderChatMarkdown(source, true);
  assert.equal(html.match(/data-chat-file=/g)?.length, 3);
  assert.match(html, /data-chat-file="dist\/site.css"/);
  assert.match(html, /data-chat-file="E:\/sample\/index.html"/);
  assert.match(html, /data-chat-file="E:\/demo%20\(1\)\/zh-CN\/index.html"/);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.match(html, /<code>E:\\sample\\index.html<\/code>/);
  assert.doesNotMatch(renderChatMarkdown(source, false), /data-chat-file=/);
  assert.doesNotMatch(renderChatMarkdown('[bad](javascript:alert(1)) <img src=x onerror=x>', true), /<img |<a |<button /);
  assert.doesNotMatch(renderChatMarkdown('`cat src/main.ts` `https://example.com/demo.html` example.com',true),/data-chat-file/);
  assert.match(renderChatMarkdown('查看：`E:\\demo (1)\\中文\\index.html`。',true),/data-chat-file="E:\/demo \(1\)\/中文\/index.html"/);
  assert.match(renderChatMarkdown('位置：src/main.ts:12。',true),/data-chat-file="src\/main.ts:12"/);
  assert.equal(renderChatMarkdown('[src/main.ts](report.md)',true).match(/data-chat-file/g)?.length,1);
});

test("recognizes source locations without turning domains, versions or commands into files", () => {
  for (const text of ["example.com/report.html", "owner/project.ai", "1.1/1.2", "`cat src/main.ts`", "logs/app.log.1"])
    assert.doesNotMatch(renderChatMarkdown(text,true), /data-chat-file=/,text);
  const html = renderChatMarkdown("查看：src/main.ts:12-18、[main.sql] 或 `C:\\site files\\首页.html`。",true);
  assert.equal(html.match(/data-chat-file=/g)?.length,3);
  assert.match(html,/data-chat-file="src\/main.ts:12-18"/);
  assert.match(html,/data-chat-file="main.sql"/);
  assert.deepEqual(chatFileLink("src/main.ts:12-18","/workspace","project-isolated"),
    {kind:"file",scope:"project",path:"src/main.ts",line:12,fragment:""});
});
