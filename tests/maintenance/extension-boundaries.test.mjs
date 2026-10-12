import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkExtensionBoundaries } from "../../scripts/check-extension-boundaries.mjs";

test("extension checks reject transitive host imports while erasing type-only declarations", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-extension-boundaries-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  write("app/core/internal.ts", "export interface Contract { value: string }; export const internal = 'host';");
  write("resources/apps/fixture/runtime.ts", "export { value } from '../../extension-runtime/shared.ts';");
  write("resources/extension-runtime/shared.ts", "import type { Contract } from '../../app/core/internal.ts'; export const value: Contract = { value: 'public' };");
  await checkExtensionBoundaries(root);
  write("resources/extension-runtime/shared.ts", "export { internal as value } from '../../app/core/internal.ts';");
  await assert.rejects(checkExtensionBoundaries(root), /excluded host sources:[\s\S]*app[\\/]core[\\/]internal\.ts/);
});
