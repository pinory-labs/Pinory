import assert from "node:assert/strict";
import test from "node:test";
import { shouldExpandComposer } from "./composer-layout.ts";

test("expands only for actual height, narrow width, or attachments", () => {
  assert.equal(shouldExpandComposer({ editorHeight: 40, composerWidth: 800, hasAttachments: false }), false);
  assert.equal(shouldExpandComposer({ editorHeight: 64, composerWidth: 800, hasAttachments: false }), true);
  assert.equal(shouldExpandComposer({ editorHeight: 40, composerWidth: 540, hasAttachments: false }), true);
  assert.equal(shouldExpandComposer({ editorHeight: 40, composerWidth: 800, hasAttachments: true }), true);
});
