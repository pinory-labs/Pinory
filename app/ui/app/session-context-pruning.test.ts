import assert from "node:assert/strict";
import test from "node:test";
import { contextPruningTitle, readContextPruningStats, readSessionContextPruningPreference, sessionContextPruningKey, writeSessionContextPruningPreference } from "./session-context-pruning.ts";

test("keeps context pruning off by default and stores choices separately for each session", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }
  };

  assert.equal(readSessionContextPruningPreference("project-a", "session-1", storage), false);
  writeSessionContextPruningPreference("project-a", "session-1", true, storage);
  assert.equal(readSessionContextPruningPreference("project-a", "session-1", storage), true);
  assert.equal(readSessionContextPruningPreference("project-a", "session-2", storage), false);
  assert.equal(readSessionContextPruningPreference("project-b", "session-1", storage), false);
  writeSessionContextPruningPreference("project-a", "session-1", false, storage);
  assert.equal(readSessionContextPruningPreference("project-a", "session-1", storage), false);
  assert.notEqual(sessionContextPruningKey("project/a", "session:1"), sessionContextPruningKey("project", "a/session:1"));
});

test("unavailable browser storage falls back to disabled without throwing", () => {
  assert.equal(readSessionContextPruningPreference("project", "session", undefined), false);
  assert.doesNotThrow(() => writeSessionContextPruningPreference("project", "session", true, undefined));
});

test("button reports enabled, no eligible results, and actual savings separately", () => {
  const stats = { changedResults: 2, originalTextChars: 72_000, projectedTextChars: 4_000 };
  assert.match(contextPruningTitle(true, null, "zh-CN"), /已开启，下次请求/);
  assert.match(contextPruningTitle(true, { changedResults: 0, originalTextChars: 0, projectedTextChars: 0 }, "zh-CN"), /没有需要压缩/);
  assert.match(contextPruningTitle(true, stats, "zh-CN"), /已压缩 2 条旧结果，少发约 68,000 个字符/);
  assert.doesNotMatch(contextPruningTitle(false, stats, "zh-CN"), /已压缩/);
  assert.match(contextPruningTitle(true, stats, "en"), /2 older results.*68,000 characters/);
  assert.deepEqual(readContextPruningStats(stats), stats);
  for (const value of [null, {}, { ...stats, changedResults: -1 }, { ...stats, originalTextChars: NaN }, { ...stats, projectedTextChars: 99_000 }]) {
    assert.equal(readContextPruningStats(value), null);
  }
});
