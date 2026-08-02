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

test("compacts multiple expanded Skills without exposing their instruction bodies", () => {
  const expanded = [
    '<skill name="orders" location="F:/skills/orders/SKILL.md">\nFirst body\n</skill>',
    '<skill name="browser-automation" location="F:/skills/browser/SKILL.md">\nSecond body\n</skill>',
    "update the selected products"
  ].join("\n\n");
  assert.equal(
    compactSkillInvocationText(expanded),
    "Skill · orders + Skill · browser-automation\n\nupdate the selected products"
  );
});
