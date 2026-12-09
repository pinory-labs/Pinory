import { resolve } from "node:path";
import { botFileSegments, type TaskFile } from "../../bots/task-files.ts";
import { maxBotFileCount, maxBotInputBytes } from "../../bots/wire.ts";
import { enforceExecutionAsync } from "../../execution-policy.ts";
import { runProjectTask } from "../../project-execution-gate.ts";
import { readOrdinarySnapshot } from "../../security/snapshot-file.ts";

/** An Agent can offer copies of attachments in its own project. Never forward a mount, share, or credential. */
export async function snapshotAgentBotAttachments(project: string, paths: readonly string[], signal?: AbortSignal): Promise<TaskFile[]> {
  if (paths.length > maxBotFileCount) throw new Error("外部 Bot 附件过多");
  if (!paths.length) return [];
  return runProjectTask(project, async () => {
    const names = new Set<string>(), files: TaskFile[] = [];
    let remaining = maxBotInputBytes;
    for (const path of paths) {
      signal?.throwIfAborted();
      const [folder, name, ...rest] = botFileSegments(path);
      if (folder !== "Attachments" || !name || rest.length || name.startsWith("."))
        throw new Error("外部 Bot 只接收当前项目 Attachments 文件夹中的普通附件");
      const key = name.normalize("NFC").toLowerCase();
      if (names.has(key)) throw new Error("重复的 Bot 附件");
      names.add(key);
      const resource = resolve(project, folder, name);
      await enforceExecutionAsync({ projectDir: project, source: "pi", capability: "file-read",
        operation: "bot.attachment.read", resource, resourceKind: "path", signal });
      const content = await readOrdinarySnapshot(resource, remaining);
      remaining -= content.byteLength;
      files.push({ name, content });
    }
    return files;
  }, signal);
}
