import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useProjectRequests } from "./project-requests.ts";

test("only the newest load in the current project lifetime may publish", () => {
  const scope = effectScope(), projectId = ref("one");
  const requests = scope.run(() => useProjectRequests(projectId))!;
  const first = requests.begin("skills"), newer = requests.begin("skills"), other = requests.begin("resources");
  assert.equal(first.current(), false);
  assert.equal(newer.current(), true);
  assert.equal(other.current(), true);
  projectId.value = "two";
  projectId.value = "one";
  assert.equal(newer.current(), false);
  const final = requests.begin("skills");
  scope.stop();
  assert.equal(final.current(), false);
});
