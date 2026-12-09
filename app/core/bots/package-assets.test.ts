import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { BotPackageAssetPlanner, isBotPackageAsset } from "./package-assets.ts";
import { isPackageCodePath } from "../extension-code.ts";
import { ExtensionProgramViews } from "../extension-program-views.ts";

test("package assembly keeps capability source modules while excluding private data files", async () => {
  const root = await mkdtemp(join(tmpdir(), "pinory-bot-package-assets-"));
  try {
    await mkdir(join(root, "lib"));
    await mkdir(join(root, "credentials"));
    await writeFile(join(root, "index.mjs"), "export {};");
    await writeFile(join(root, "lib", "secret-broker-client.mjs"), "export {};");
    await writeFile(join(root, "lib", "normal.json"), "{}");
    await writeFile(join(root, "lib", "auth-state.json"), '{"cookie":"private"}');
    await writeFile(join(root, "credentials", "token.json"), '{"token":"private"}');
    const programViews = new ExtensionProgramViews(join(root, ".program-cache"));
    const planner = new BotPackageAssetPlanner(programViews);
    const target = "/workspace/package/extension-1";
    await planner.mount(root, target, name => isPackageCodePath(name) || name.endsWith(".json"), ["index.mjs"]);
    assert.equal(planner.hasFile(root, "index.mjs"), true);
    assert.equal(planner.hasFile(root, "lib/secret-broker-client.mjs"), true);
    assert.equal(planner.hasFile(root, "lib/normal.json"), true);
    assert.equal(planner.hasFile(root, "lib/auth-state.json"), false);
    assert.equal(planner.hasFile(root, "credentials/token.json"), false);
    assert.equal(planner.mounts.length, 1);
    const [mount] = planner.mounts;
    assert.equal(mount!.target, target);
    assert.deepEqual((await readdir(mount!.source)).sort(), ["index.mjs", "lib"]);
    assert.deepEqual((await readdir(join(mount!.source, "lib"))).sort(), ["normal.json", "secret-broker-client.mjs"]);
    await assert.rejects(new BotPackageAssetPlanner(programViews).mount(root, target,
      name => name.endsWith(".json"), ["lib/auth-state.json"]), /缺少/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("installed program views are shared by unchanged package builds and preserve a running revision after an edit", async () => {
  const root = await mkdtemp(join(tmpdir(), "pinory-bot-program-revisions-"));
  const source = join(root, "extension");
  const programViews = new ExtensionProgramViews(join(root, "program-cache"));
  const file = join(source, "index.mjs");
  const assemble = async (target: string) => {
    const planner = new BotPackageAssetPlanner(programViews);
    await planner.mount(source, target, isBotPackageAsset, ["index.mjs"], { childMounts: [`${target}/node_modules`] });
    return planner.mounts[0]!.source;
  };
  try {
    await mkdir(join(source, "node_modules"), { recursive: true });
    await writeFile(join(source, "node_modules", "local-only.mjs"), "export default 1;\n");
    await writeFile(file, "export default 'old';\n");
    const [first, concurrent] = await Promise.all([
      assemble("/workspace/package/extensions/extension-1"),
      assemble("/workspace/package/extensions/extension-2"),
    ]);
    assert.equal(first, concurrent);
    assert.deepEqual(await readdir(join(first, "node_modules")), []);
    assert.equal(await readFile(join(first, "index.mjs"), "utf8"), "export default 'old';\n");
    await writeFile(file, "export default 'new version';\n");
    const updated = await assemble("/workspace/package/extensions/extension-1");
    assert.notEqual(updated, first);
    assert.equal(await readFile(join(updated, "index.mjs"), "utf8"), "export default 'new version';\n");
    assert.equal(await readFile(join(first, "index.mjs"), "utf8"), "export default 'old';\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});
