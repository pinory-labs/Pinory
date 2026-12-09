import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { projectRoot, runtimeBashDir, runtimeBashInstallation, runtimeDir } from "../paths.ts";

const bundledBashAvailable = process.platform === "win32" && Boolean(runtimeBashInstallation);

test("relocated Pinory selects its bundled Bash from a different project cwd", { skip: !bundledBashAvailable }, () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-relocation-"));
  const relocated = join(root, "Pinory moved with spaces");
  const cwd = join(root, "unrelated project");
  try {
    mkdirSync(cwd, { recursive: true });
    for (const file of ["app/core/paths.ts", "app/core/agent-context.ts", "app/core/path-utils.ts", "resources/extension-runtime/path.ts", "app/core/runtime-env.ts", "app/core/security/shell-config.ts",
      "resources/extension-runtime/runtime-environment.mjs", "resources/extension-runtime/runtime-manager.mjs",
      "resources/extension-runtime/package-fingerprint.mjs", "resources/extension-runtime/runtime-lock.mjs", "resources/extension-runtime/dependency-layout.mjs"]) {
      const target = join(relocated, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(projectRoot, file), target);
    }
    writeFileSync(join(relocated, "package.json"), '{"type":"module"}');
    mkdirSync(join(relocated, "runtime"));
    const relocatedBashDir = join(relocated, "runtime", relative(runtimeDir, runtimeBashDir));
    mkdirSync(dirname(relocatedBashDir), { recursive: true });
    cpSync(runtimeBashDir, relocatedBashDir, { recursive: true });
    symlinkSync(join(projectRoot, "node_modules"), join(relocated, "node_modules"), "junction");
    const script = `
      import { spawnSync } from 'node:child_process';
      import { createPinoryEnvironment } from ${JSON.stringify(pathToFileURL(join(relocated, "app/core/runtime-env.ts")).href)};
      import { getPinoryShellConfig, pinoryShellEnvironment } from ${JSON.stringify(pathToFileURL(join(relocated, "app/core/security/shell-config.ts")).href)};
      const environment = createPinoryEnvironment();
      const config = await getPinoryShellConfig();
      const shellEnvironment = pinoryShellEnvironment(environment);
      const result = spawnSync(config.shell, [...config.args, "find . -maxdepth 0; printf 'a\\nb\\n' | sort -r; command -v find; command -v tar; command -v bash"],
        { env: shellEnvironment, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      console.log(JSON.stringify({ config, path: environment.PATH, shellPath: shellEnvironment.PATH,
        shellPathKeys: Object.keys(shellEnvironment).filter(key => key.toLowerCase() === 'path'),
        status: result.status, stdout: result.stdout, stderr: result.stderr }));
    `;
    const environment = { ...process.env };
    delete environment.PINORY_RUNTIME_DIR;
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
      cwd, env: environment, encoding: "utf8", windowsHide: true, timeout: 20000
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout) as { config: { shell: string; args: string[] }; path: string; shellPath: string; shellPathKeys: string[]; status: number; stdout: string; stderr: string };
    assert.equal(result.config.shell, join(relocatedBashDir, String(runtimeBashInstallation!.manifest.executable)));
    assert.equal(basename(result.config.shell).toLowerCase(), "bash.exe");
    assert.deepEqual(result.config.args, ["-c"]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), [".", "b", "a", "/usr/bin/find", "/usr/bin/tar", "/usr/bin/bash"]);
    assert.equal(result.path.split(";").some((entry: string) => entry.toLowerCase() === join(relocatedBashDir, "usr", "bin").toLowerCase()), false);
    assert.equal(result.shellPath!.split(";")[0].toLowerCase(), join(relocatedBashDir, "usr", "bin").toLowerCase());
    assert.deepEqual(result.shellPathKeys, ["PATH"]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
