import assert from "node:assert/strict";
import { delimiter, join } from "node:path";
import test from "node:test";
import { runtimeHomeDir } from "./paths.ts";
import { createPiAgentUiEnvironment, prependPathEntries } from "./runtime-env.ts";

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

test("portable child processes keep generated home data under runtime-home", () => {
  const environment = createPiAgentUiEnvironment({
    HOME: "outside-home",
    USERPROFILE: "outside-profile",
    APPDATA: "outside-appdata",
    LOCALAPPDATA: "outside-localappdata"
  });

  assert.equal(environment.HOME, runtimeHomeDir);
  assert.equal(environment.USERPROFILE, runtimeHomeDir);
  assert.equal(environment.XDG_CACHE_HOME, join(runtimeHomeDir, ".cache"));
  assert.equal(environment.COREPACK_HOME, join(runtimeHomeDir, "tool-cache", "corepack"));
  assert.equal(environment.NPM_CONFIG_STORE_DIR, join(runtimeHomeDir, "tool-cache", "pnpm-store"));
  assert.equal(environment.PIP_CACHE_DIR, join(runtimeHomeDir, "tool-cache", "pip-cache"));
  if (process.platform === "win32") {
    assert.equal(environment.APPDATA, join(runtimeHomeDir, "AppData", "Roaming"));
    assert.equal(environment.LOCALAPPDATA, join(runtimeHomeDir, "AppData", "Local"));
    assert.equal(environment.TEMP, join(runtimeHomeDir, "Temp"));
  }
});
