import assert from "node:assert/strict";
import test from "node:test";
import { mcpDisplayNames } from "./mcp-display.ts";

test("chat uses the package language, then English, then the registered label or local id", () => {
  const pkg = { kind: "app" as const, id: "pinory-browser", servers: ["browser"], tools: {
    "browser/workflow_replay": { en: { name: "Replay workflow" }, "zh-CN": { name: "工作流回放" } },
  } };
  const prefix = "mcp__app__pinory_browser__browser__";
  const labels = [{ name: prefix + "inspect", label: "Inspect page" }];
  const zh = mcpDisplayNames([{ ...pkg, name: "浏览器" }], "zh-CN", labels);
  const fr = mcpDisplayNames([{ ...pkg, name: "Browser" }], "fr", labels);
  assert.equal(zh(prefix + "workflow_replay"), "浏览器 › 工作流回放");
  assert.equal(fr(prefix + "workflow_replay"), "Browser › Replay workflow");
  assert.equal(fr(prefix + "inspect"), "Browser › Inspect page");
  assert.equal(fr(prefix + "local__name"), "Browser › local__name");
  assert.equal(fr("mcp__plugin__pinory_browser__browser__inspect"), undefined);
});
