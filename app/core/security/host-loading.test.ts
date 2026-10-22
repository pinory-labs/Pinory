import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { projectRoot } from "../paths.ts";

test("Runner and source MCP host imports stay lightweight, including the bundled Runner", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-host-imports-"));
  try {
    symlinkSync(join(projectRoot, "node_modules"), join(root, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    const entry = join(root, "host.js");
    await build({ stdin: { contents: 'import "./app/core/security/runner.ts";', resolveDir: projectRoot },
      outfile: entry, bundle: true, packages: "external", platform: "node", format: "esm", target: "node22", logLevel: "silent" });
    for (const path of [join(projectRoot, "app/core/extension-worker-host.ts"), entry]) {
      const source = `import assert from 'node:assert/strict'; import {registerHooks} from 'node:module';
        const loaded=[]; registerHooks({load(url,c,next){loaded.push(url);return next(url,c);}});
        await import(${JSON.stringify(pathToFileURL(path).href)});
        assert.deepEqual(loaded.filter(url=>/node_modules.*(?:earendil-works|modelcontextprotocol)/.test(url)),[]);`;
      const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", source], {
        cwd: projectRoot, env: process.env, encoding: "utf8", windowsHide: true, timeout: 30000,
      });
      assert.equal(result.status, 0, result.stderr || String(result.error));
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
