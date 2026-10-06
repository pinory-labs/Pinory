import assert from "node:assert/strict";
import { delimiter, join } from "node:path";
import test from "node:test";
import { cacheDir, runtimeHomeDir } from "./paths.ts";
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

test("portable child processes share one cache root while keeping their HOME separate", () => {
  const environment = createPiAgentUiEnvironment({
    HOME: "outside-home",
    USERPROFILE: "outside-profile",
    APPDATA: "outside-appdata",
    LOCALAPPDATA: "outside-localappdata"
  });

  assert.equal(environment.HOME, runtimeHomeDir);
  assert.equal(environment.USERPROFILE, runtimeHomeDir);
  assert.equal(environment.PINORY_CACHE_DIR, cacheDir);
  assert.equal(environment.PIAGENTUI_CACHE_DIR, cacheDir);
  assert.equal(environment.XDG_CACHE_HOME, join(cacheDir, "xdg"));
  assert.equal(environment.COREPACK_HOME, join(cacheDir, "corepack"));
  assert.equal(environment.NPM_CONFIG_CACHE, join(cacheDir, "npm-cache"));
  assert.equal(environment.NPM_CONFIG_STORE_DIR, join(cacheDir, "pnpm-store"));
  assert.equal(environment.PNPM_STORE_DIR, join(cacheDir, "pnpm-store"));
  assert.equal(environment.PIP_CACHE_DIR, join(cacheDir, "pip-cache"));
  assert.equal(environment.NPM_CONFIG_PREFIX, join(runtimeHomeDir, "npm-global"));
  if (process.platform === "win32") {
    assert.equal(environment.APPDATA, join(runtimeHomeDir, "AppData", "Roaming"));
    assert.equal(environment.LOCALAPPDATA, join(runtimeHomeDir, "AppData", "Local"));
    assert.equal(environment.TEMP, join(runtimeHomeDir, "Temp"));
  }
});
