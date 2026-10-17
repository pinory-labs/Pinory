import assert from "node:assert/strict";
import test from "node:test";
import { readSessionContextPruningPreference, sessionContextPruningKey, writeSessionContextPruningPreference } from "./session-context-pruning.ts";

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
