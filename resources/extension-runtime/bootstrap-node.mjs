import { lstatSync, mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveLanguageRuntime } from "./runtime-manager.mjs";

// The official Node image is the bootstrap source. Expose that distribution
// through the shared runtime, without copying it or importing a system Python.
const runtime = process.env.PINORY_RUNTIME_DIR || "/app/runtime";
const target = join(runtime, "node", `${process.versions.node}-${process.platform}-${process.arch}`);
const distribution = dirname(dirname(process.execPath));
mkdirSync(dirname(target), { recursive: true });
const present = lstatSync(target, { throwIfNoEntry: false });
if (present?.isSymbolicLink() && readlinkSync(target) !== distribution) {
  throw new Error("Unexpected Node runtime link: " + target);
}
if (!present) symlinkSync(distribution, target, "dir");
const node = await resolveLanguageRuntime({ language: "node", version: ">=22.21.1", layout: { runtime } });
console.log(node.executable);
