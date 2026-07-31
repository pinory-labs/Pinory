import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const panelSource = readFileSync(
  join(process.cwd(), "resources", "extensions", "pi-secrets-local", "panel", "index.html"),
  "utf8"
);

test("local secret panel captures form references before asynchronous work", () => {
  for (const formId of ["create-form", "add-form", "replace-form", "password-form"]) {
    const listenerStart = panelSource.indexOf(`document.getElementById("${formId}").addEventListener("submit"`);
    assert.notEqual(listenerStart, -1, `${formId} submit listener is missing`);

    const currentRegistration = panelSource.indexOf(".addEventListener(", listenerStart);
    const nextListener = panelSource.indexOf(".addEventListener(", currentRegistration + 1);
    const listener = panelSource.slice(listenerStart, nextListener === -1 ? panelSource.length : nextListener);
    const captureIndex = listener.indexOf("const form = event.currentTarget;");
    const awaitIndex = listener.indexOf("await ");

    assert.notEqual(captureIndex, -1, `${formId} must capture currentTarget`);
    assert.notEqual(awaitIndex, -1, `${formId} must perform asynchronous work`);
    assert.ok(captureIndex < awaitIndex, `${formId} must capture currentTarget before awaiting`);
    assert.doesNotMatch(listener.slice(awaitIndex), /event\.currentTarget/);
  }
});
