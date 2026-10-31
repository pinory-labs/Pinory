import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const match = /^pnpm@([^+]+)(?:\+.*)?$/.exec(manifest.packageManager ?? "");
if (!match) throw new Error("package.json must pin pnpm with packageManager");

const pinoryHome = resolve(process.env.PINORY_HOME || join(root, "userdata"));
const corepackHome = join(pinoryHome, ".pi", "cache", "corepack");
// pnpm 12 ships an ES module entry; Corepack's generated pnpm.cjs target is stale.
const pnpmEntry = join(corepackHome, "v1", "pnpm", match[1], "bin", "pnpm.mjs");
const env = {
  ...process.env,
  COREPACK_HOME: corepackHome,
  NPM_CONFIG_CACHE: process.env.NPM_CONFIG_CACHE || join(pinoryHome, ".pi", "cache", "npm-cache"),
};

let command;
let args;
let shell = false;
if (existsSync(pnpmEntry)) {
  command = process.execPath;
  args = [pnpmEntry, ...process.argv.slice(2)];
} else {
  const npmCli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const npmArgs = ["exec", "--yes", `--package=pnpm@${match[1]}`, "--", "pnpm", ...process.argv.slice(2)];
  if (existsSync(npmCli)) {
    command = process.execPath;
    args = [npmCli, ...npmArgs];
  } else {
    command = process.platform === "win32" ? "npm.cmd" : "npm";
    args = npmArgs;
    shell = process.platform === "win32";
  }
}

const result = spawnSync(command, args, {
  cwd: process.cwd(),
  env,
  stdio: "inherit",
  windowsHide: true,
  shell,
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
