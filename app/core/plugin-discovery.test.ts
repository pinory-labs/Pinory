import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { discoverPluginResources } from "./plugin-discovery.ts";

test("discovers plugins in a stable name order within each scope", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-plugin-order-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");

  try {
    for (const path of [
      join(agentDir, "extensions", "zeta"),
      join(agentDir, "extensions", "Alpha"),
      join(cwd, ".pi", "extensions", "gamma"),
      join(cwd, ".pi", "extensions", "Beta")
    ]) mkdirSync(path, { recursive: true });

    const resources = discoverPluginResources({ cwd, agentDir, includeDisabled: true });
    assert.deepEqual(resources.filter((item) => item.scope === "global").map((item) => basename(item.path)), ["Alpha", "zeta"]);
    assert.deepEqual(resources.filter((item) => item.scope === "project").map((item) => basename(item.path)), ["Beta", "gamma"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
