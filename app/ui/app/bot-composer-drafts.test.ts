import assert from "node:assert/strict";
import test from "node:test";
import { botSubmission } from "./bot-composer-drafts.ts";

const files = [{ name: "report.txt", path: "report.txt", size: 12 }];
const attempt = { id: "original", text: "Review this.", attachmentOnly: true, files, freeOnly: true, maximum: 1, configuredMaximum: "" };
const draft = { text: "", files, attempt };

test("an attachment retry keeps its original request and language until the payload changes", () => {
  const retry = botSubmission(draft, "", "Bitte prüfen.");
  assert.equal(retry.message, attempt.text);
  assert.equal(retry.sameAttempt, attempt);
  assert.equal(botSubmission({ ...draft, files: [...files] }, "", "Bitte prüfen.").sameAttempt, undefined);
  assert.equal(botSubmission(draft, "3", "Bitte prüfen.").sameAttempt, undefined);
});

test("clearing a manually entered prompt never resubmits it with the attachments", () => {
  const edited = botSubmission({ ...draft, attempt: { ...attempt, attachmentOnly: false } }, "", "Please see the attachment.");
  assert.equal(edited.message, "Please see the attachment.");
  assert.equal(edited.sameAttempt, undefined);
  assert.equal(edited.attachmentOnly, true);
});
