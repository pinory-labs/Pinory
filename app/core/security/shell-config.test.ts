import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { projectRoot, runtimeGitDir } from "../paths.ts";

const bundledBashAvailable = process.platform === "win32" && existsSync(join(runtimeGitDir, "bin", "bash.exe"));

test("relocated Pinory selects its bundled Bash from a different project cwd", { skip: !bundledBashAvailable }, () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-relocation-"));
  const relocated = join(root, "Pinory moved with spaces");
  const cwd = join(root, "unrelated project");
  try {
    mkdirSync(cwd, { recursive: true });
    for (const file of ["app/core/paths.ts", "app/core/runtime-env.ts", "app/core/security/shell-config.ts", "resources/extension-runtime/runtime-environment.mjs"]) {
      const target = join(relocated, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(projectRoot, file), target);
    }
    writeFileSync(join(relocated, "package.json"), '{"type":"module"}');
    mkdirSync(join(relocated, "runtime"));
    // Reuse the large runtime through junctions; all installation paths still
    // resolve under the relocated root, including the executable selected.
    symlinkSync(runtimeGitDir, join(relocated, "runtime", "git"), "junction");
    symlinkSync(join(projectRoot, "node_modules"), join(relocated, "node_modules"), "junction");
    const script = `
      import { spawnSync } from 'node:child_process';
      import { createPinoryEnvironment } from ${JSON.stringify(pathToFileURL(join(relocated, "app/core/runtime-env.ts")).href)};
      import { getPinoryShellConfig } from ${JSON.stringify(pathToFileURL(join(relocated, "app/core/security/shell-config.ts")).href)};
      const environment = createPinoryEnvironment();
      Object.assign(process.env, environment);
      const config = await getPinoryShellConfig();
      const result = spawnSync(config.shell, [...config.args, "find . -maxdepth 0; printf 'a\\nb\\n' | sort -r; command -v tar; command -v bash"],
        { env: environment, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      console.log(JSON.stringify({ config, path: environment.PATH, status: result.status, stdout: result.stdout, stderr: result.stderr }));
    `;
    const environment = { ...process.env };
    delete environment.PINORY_RUNTIME_DIR;
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
      cwd, env: environment, encoding: "utf8", windowsHide: true, timeout: 20000
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.config.shell, join(relocated, "runtime", "git", "bin", "bash.exe"));
    assert.deepEqual(result.config.args, ["-c"]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), [".", "b", "a", "/usr/bin/tar", "/usr/bin/bash"]);
    assert.equal(result.path.split(";").some((entry: string) => entry.toLowerCase() === join(relocated, "runtime", "git", "usr", "bin").toLowerCase()), false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
