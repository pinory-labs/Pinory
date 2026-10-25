import assert from "node:assert/strict";
import { test } from "node:test";
import { refreshExtensionDrafts, type ExtensionDraft } from "./extension-drafts.ts";

const baseline = (): ExtensionDraft => ({ enabled: true, backgroundEnabled: false, config: { note: "saved" } });

test("late catalog responses preserve edited fields while refreshing untouched fields", () => {
  const previous = { app: baseline(), plugin: baseline(), clean: baseline(), removed: baseline() };
  const drafts = {
    app: { ...baseline(), enabled: false, config: { note: "unsaved" } },
    plugin: { ...baseline(), backgroundEnabled: true },
    clean: baseline(), removed: baseline()
  };
  const next = {
    app: { ...baseline(), backgroundEnabled: true, config: { note: "server" } },
    plugin: { ...baseline(), config: { note: "refreshed" } },
    clean: { ...baseline(), enabled: false }, added: baseline()
  };
  assert.deepEqual(refreshExtensionDrafts(previous, next, drafts), {
    app: { enabled: false, backgroundEnabled: true, config: { note: "unsaved" } },
    plugin: { enabled: true, backgroundEnabled: true, config: { note: "refreshed" } },
    clean: next.clean, added: next.added
  });
});

test("cleared drafts and catalogs from another project take the new server baseline", () => {
  const next = { app: baseline() }, edited = { app: { ...baseline(), config: { note: "other project" } } };
  assert.deepEqual(refreshExtensionDrafts({}, next, edited), next);
  assert.deepEqual(refreshExtensionDrafts(next, next, {}), next);
});
