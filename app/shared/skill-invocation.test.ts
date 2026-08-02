import assert from "node:assert/strict";
import test from "node:test";
import { compactSkillInvocationContent, compactSkillInvocationText } from "./skill-invocation.ts";

test("compacts expanded Skill content to its name and original user text", () => {
  const expanded = '<skill name="browser-automation" location="F:/plugin/SKILL.md">\nReferences are relative.\n\nLarge instructions\n</skill>\n\nopen the orders page';
  assert.equal(compactSkillInvocationText(expanded), "Skill · browser-automation\n\nopen the orders page");
  assert.deepEqual(compactSkillInvocationContent([{ type: "text", text: expanded }]), [{
    type: "text",
    text: "Skill · browser-automation\n\nopen the orders page"
  }]);
});
