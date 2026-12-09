import { lstatSync } from "node:fs";
import { resolve } from "node:path";
import type { UiMcpServerConfig } from "../types.ts";

const packagePath = /^(?:\.\/)?[\w@.-]+(?:\/[\w@.-]+)*$/;
const executableName = /^[a-z0-9][a-z0-9._+-]*$/i;

function relativePackagePath(value: string) {
  if (!packagePath.test(value)) return;
  const path = value.replace(/^\.\//, "");
  if (path.split("/").every(part => !part.startsWith("."))) return path;
}

/** A command runs in the task. Manifest fields cannot import host paths or approval state. */
export function botMcpCommandIssue(config: UiMcpServerConfig): string | undefined {
  const { command, environment, cwd } = config;
  if (!command || !(executableName.test(command) || command.startsWith("./") && relativePackagePath(command)))
    return "命令必须使用隔离环境中的程序名或包内相对路径";
  if (cwd && cwd !== "." && cwd !== "./" && !relativePackagePath(cwd))
    return "工作目录必须位于扩展包内";
  for (const runtime of [environment, ...Object.values(environment?.subprocesses ?? {})]) {
    if (runtime?.executable && !relativePackagePath(runtime.executable))
      return "自带解释器必须使用包内相对路径";
  }
}

export function planBotMcpCommand(config: UiMcpServerConfig, root: string, target: string,
  includeFile: (name: string) => string) {
  const issue = botMcpCommandIssue(config);
  if (issue) throw new Error(issue);
  const cwd = config.cwd ? relativePackagePath(config.cwd) ?? "" : "";
  const cwdPath = cwd ? resolve(root, cwd) : root;
  const cwdStat = lstatSync(cwdPath);
  if (!cwdStat.isDirectory() || cwdStat.isSymbolicLink()) throw new Error("扩展包工作目录无效");
  const command = config.command!.startsWith("./") ? `${target}/${includeFile(config.command!)}` : config.command!;
  const args = (config.args ?? []).map(arg => {
    const name = relativePackagePath(arg);
    if (!name) return arg;
    const entry = cwd ? `${cwd}/${name}` : name;
    const stat = lstatSync(resolve(root, entry), { throwIfNoEntry: false });
    if (!stat || stat.isDirectory()) return arg;
    return `${target}/${includeFile(entry)}`;
  });
  for (const runtime of [config.environment, ...Object.values(config.environment?.subprocesses ?? {})])
    if (runtime?.executable) includeFile(runtime.executable);
  return { transport: "command" as const, command, args, env: config.env, environment: config.environment,
    cwd: config.cwd ? `${target}${cwd ? "/" + cwd : ""}` : undefined, protocolVersion: config.protocolVersion };
}
