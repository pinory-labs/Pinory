import assert from "node:assert/strict";
import { delimiter } from "node:path";
import test from "node:test";
import { prependPathEntries } from "./runtime-env.ts";

test("portable runtime paths take precedence without duplicating inherited entries", () => {
  const runtimeBashDir = "runtime-git-bin";
  const runtimeGitCmdDir = "runtime-git-cmd";
  const systemDir = "system-bin";
  const result = prependPathEntries(
    [systemDir, runtimeBashDir].join(delimiter),
    [runtimeBashDir, runtimeGitCmdDir]
  ).split(delimiter);

  assert.deepEqual(result, [
    runtimeBashDir,
    runtimeGitCmdDir,
    systemDir
  ]);
});
