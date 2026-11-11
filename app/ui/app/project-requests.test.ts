import assert from "node:assert/strict";
import { test } from "node:test";
import { ProjectRequests } from "./project-requests.ts";

test("only the newest load in the current project lifetime may publish", () => {
  const requests = new ProjectRequests("one");
  const first = requests.begin("skills"), newer = requests.begin("skills"), other = requests.begin("resources");
  assert.equal(first.current(), false);
  assert.equal(newer.current(), true);
  assert.equal(other.current(), true);
  requests.setProject("two");
  requests.setProject("one");
  assert.equal(newer.current(), false);
  const final = requests.begin("skills");
  requests.dispose();
  assert.equal(final.current(), false);
});
