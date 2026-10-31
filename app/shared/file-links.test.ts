import test from "node:test";
import assert from "node:assert/strict";
import { resolveFileLink, textFileLinks } from "../../resources/extension-runtime/file-links.ts";
import { renderFileMarkdown } from "../../resources/extension-runtime/file-markdown.ts";

test("server file links resolve Windows, Linux, file URLs, encoded names and line suffixes", () => {
  for (const [root, href, path, line] of [
    ["F:\\Pinory", "F:\\Pinory\\reports\\中文.md:12:3", "reports/中文.md", 12],
    ["F:/Pinory", "f:/pinory/reports/test.md#L5", "reports/test.md", 5],
    ["F:/Pinory", "file:///F:/Pinory/reports/a%20b.md", "reports/a b.md"],
    ["/data/project", "/data/project/reports/中文.md", "reports/中文.md"],
    ["/data/project", "file:///data/project/reports/a%23b.md", "reports/a#b.md"],
    ["//nas/share/project", "file://nas/share/project/reports/a.md", "reports/a.md"],
    ["/data/project", "reports/a%2520b.md", "reports/a%20b.md"],
    ["/data/project", "reports/../a.md", "a.md"],
    ["/data/project", "linked.md:35", "linked.md", 35],
  ] as const) {
    const link = resolveFileLink(href, root);
    assert.equal(link.kind, "file", href);
    if (link.kind === "file") { assert.equal(link.path, path); assert.equal(link.line, line); }
  }
});

test("document links resolve outside-project paths without granting access, and reject foreign OS paths", () => {
  for (const root of ["F:/project", "/data/project"]) {
    const link = resolveFileLink("../images/图.png", root, "docs/guide/readme.md");
    assert.deepEqual(link, { kind: "file", path: "docs/images/图.png", fragment: "" });
    assert.equal(resolveFileLink("../../../secret", root, "docs/readme.md").kind, "file");
  }
  for (const [root, href] of [["/data/project", "F:/project/readme.md"], ["F:/project", "/data/project/readme.md"],
    ["/data/project", "javascript:alert(1)"],
    ["/data/project", "data:text/html,hi"], ["/data/project", "%00.txt"]]) assert.equal(resolveFileLink(href!, root!).kind, "invalid", href);
  assert.deepEqual(resolveFileLink("#中文标题", "/project"), { kind: "anchor", fragment: "中文标题" });
  assert.deepEqual(resolveFileLink("../secret.md", "/data/project"), { kind: "file", path: "/data/secret.md", fragment: "" });
  assert.deepEqual(resolveFileLink("../other.md", "F:/project", "F:/elsewhere/docs/readme.md"), { kind: "file", path: "F:/elsewhere/other.md", fragment: "" });
  assert.deepEqual(resolveFileLink("file://nas/share/other/a.md", "//nas/share/project"), { kind: "file", path: "//nas/share/other/a.md", fragment: "" });
  assert.deepEqual(resolveFileLink("https://example.com/a?b#c", "/project"), { kind: "external", url: "https://example.com/a?b#c" });
});

test("chat links preserve normal prose and recognize explicit links and path references", () => {
  const text = '请看 [报告](F:/Pinory/reports/a.md:8)，或 `reports/中文 文档.md`，另见 /data/project/a.md。普通 `someOption` 和 UI/HTTP 保留。';
  const parts = textFileLinks(text);
  assert.deepEqual(parts.filter(part => part.href).map(part => part.href), ['F:/Pinory/reports/a.md:8', 'reports/中文 文档.md', '/data/project/a.md']);
  assert.ok(parts.some(part => part.text.includes('普通 `someOption` 和 UI/HTTP 保留。')));
  assert.deepEqual(textFileLinks('文件 file:///data/project/a.md。').filter(part => part.href).map(part => part.href), ['file:///data/project/a.md']);
});

test("Markdown preview never navigates to browser filesystem or script URLs", () => {
  const html = renderFileMarkdown('# 标题\n\n[相对](../other.md) [Win](F:/project/a.md) [File](file:///F:/project/a.md) [网页](https://example.com) [锚点](#标题)\n\n![图片](../images/pic.png)\n\n<script>bad()</script> [坏](javascript:alert(1))', {
    projectPath: 'F:/project', documentPath: 'docs/readme.md', fileUrl: path => '/api/file?path=' + encodeURIComponent(path)
  });
  assert.match(html, /id="标题"/); assert.match(html, /data-file-link="\.\.\/other.md"/);
  assert.match(html, /data-file-link="F:\/project\/a.md"/); assert.match(html, /data-file-link="file:\/\/\/F:\/project\/a.md"/);
  assert.match(html, /src="\/api\/file\?path=images%2Fpic.png"/);
  assert.doesNotMatch(html, /href="(?:file:|F:|javascript:)|<script>/);
});

test("chat does not turn tool identifiers, extensions and private directory names into files", () => {
  const text = '执行 `functions.bash`，保存 `.mjs`，不要开放 `.pi`。报告在 `宿主限制问题复现.md`，源码在 `.pi/apps/example/runtime.mjs`，也可用 `./.env` 或 [自定义格式](result.custom)。';
  assert.deepEqual(textFileLinks(text).filter(part => part.href).map(part => part.href),
    ['宿主限制问题复现.md', '.pi/apps/example/runtime.mjs', './.env', 'result.custom']);
  for (const value of ['.mjs', '.pi', 'functions.bash', 'foo.bar', 'object.method'])
    assert.deepEqual(textFileLinks('`' + value + '`'), [{ text: '`' + value + '`' }]);
});
