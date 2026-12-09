import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { replaceFileAtomic } from "../../../resources/extension-runtime/server-files.ts";
import { pathKey } from "../path-utils.ts";
import { botFileSegments, type TaskFile } from "./task-files.ts";
import { acquireProjectTask } from "../project-execution-gate.ts";
import { enforceExecutionAsync } from "../execution-policy.ts";
import { findProject } from "../project-store.ts";
import { controlPlane } from "../control-plane/index.ts";
import { currentRequestIdentity } from "../request-identity.ts";
import type { BotRunView } from "../../shared/bots.ts";

const outputDirectory = "Bot 输出";

function projectOutputPath(run: string, name: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(run)) throw new Error("Bot 任务编号无效");
  const parts = botFileSegments(name);
  if (parts.some(part => part.startsWith("."))) throw new Error("Bot 输出不能保存为项目隐藏文件");
  return [outputDirectory, run, ...parts];
}

function ensureOutputDirectory(path: string) {
  try { mkdirSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(realpathSync(path)) !== pathKey(path))
    throw new Error("Bot 输出目录不能使用链接");
}

function storeProjectFile(root: string, path: string[], content: Uint8Array) {
  let directory = root;
  for (const part of path.slice(0, -1)) {
    directory = join(directory, part);
    ensureOutputDirectory(directory);
  }
  const target = join(directory, path.at(-1)!);
  try {
    replaceFileAtomic(target, content);
  } catch (error) {
    if (pathKey(realpathSync(directory)) !== pathKey(directory)) throw new Error("Bot 输出目录已变更");
    let existing;
    try { existing = lstatSync(target); } catch { throw error; }
    if (!existing.isFile() || existing.nlink !== 1 || existing.size !== content.byteLength ||
        pathKey(realpathSync(target)) !== pathKey(target) || !readFileSync(target).equals(content))
      throw new Error("项目中已有同名文件");
  }
}

/** Save only after an explicit request, under the recipient's current project authority. */
export async function saveBotOutput(projectId: string, run: string, output: TaskFile, stillAccessible?: () => void) {
  const identity = currentRequestIdentity(), project = findProject(projectId);
  if (!identity || !project) throw new Error("请选择有访问权的项目");
  const path = projectOutputPath(run, output.name);
  const lease = await acquireProjectTask(project.path);
  try {
    await enforceExecutionAsync({ projectDir: project.path, source: "system", capability: "file-write",
      operation: "bot.output.save", resourceKind: "path", resource: join(project.path, ...path) });
    controlPlane().identity.assertAuthority(identity);
    if (findProject(projectId)?.path !== project.path) throw new Error("项目已更改，请重新打开");
    stillAccessible?.();
    storeProjectFile(realpathSync(project.path), path, output.content);
    const relative = path.join("/");
    controlPlane().database.sql.prepare(`INSERT INTO bot_project_output_saves VALUES(?,?,?,?,?)
      ON CONFLICT(project_id,owner_id,run_id,name) DO UPDATE SET path=excluded.path`)
      .run(projectId, identity.userId, run, output.name, relative);
    return { path: relative };
  } finally { lease.release(); }
}

/** Only look up receipts for files in the authorized response; never scan the project. */
export function withSavedBotOutputs<T extends Pick<BotRunView, "id" | "files">>(projectId: string | null, runs: T[]): T[] {
  const actor = currentRequestIdentity();
  if (!actor || !projectId || !runs.some(run => run.files?.length) || !findProject(projectId)) return runs;
  const ids = runs.filter(run => run.files?.length).map(run => run.id);
  const matches = controlPlane().database.sql.prepare(`SELECT run_id,name,path FROM bot_project_output_saves
    WHERE project_id=? AND owner_id=? AND run_id IN (SELECT value FROM json_each(?))`)
    .all(projectId, actor.userId, JSON.stringify(ids));
  if (!matches.length) return runs;
  const byOutput = new Map(matches.map(item => [JSON.stringify([item.run_id, item.name]), String(item.path)]));
  return runs.map(run => run.files?.length ? { ...run, files: run.files.map(file => {
    const savedPath = byOutput.get(JSON.stringify([run.id, file.name]));
    return savedPath ? { ...file, savedPath } : file;
  }) } : run);
}
