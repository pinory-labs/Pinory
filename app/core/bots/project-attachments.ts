import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { serverFilePath } from "../../../resources/extension-runtime/server-files.ts";
import { HttpError } from "../../../resources/extension-runtime/http.ts";
import { isBotAttachmentName, isOrdinaryBotFileName, maxBotFileCount, maxBotInputBytes } from "../../shared/bots.ts";
import { splitInlineFileReferences } from "../../shared/prompt-file-references.ts";
import { controlPlane } from "../control-plane/index.ts";
import { enforceExecutionAsync } from "../execution-policy.ts";
import { pathsEqual } from "../path-utils.ts";
import { acquireProjectTask } from "../project-execution-gate.ts";
import { findProject } from "../project-store.ts";
import { currentRequestIdentity } from "../request-identity.ts";
import { readOrdinarySnapshot } from "../security/snapshot-file.ts";
import type { TaskFile } from "./task-files.ts";

function segments(path: string) {
  const parts = path ? path.split("/") : [];
  if (path.length > 4096 || parts.some(part => !isOrdinaryBotFileName(part)))
    throw new HttpError(403, "只能选择项目里的普通文件或文件夹。");
  return parts;
}

/** Project paths exist only at the caller's host. The Bot receives names and bytes. */
async function withProjectFiles<T>(id: string, use: (open: (path: string) => Promise<string>) => Promise<T>) {
  const identity = currentRequestIdentity(), project = findProject(id);
  if (!identity || !project) throw new HttpError(404, "当前项目不可访问。");
  const lease = await acquireProjectTask(project.path);
  try {
    const root = await realpath(project.path).catch(() => { throw new HttpError(404, "项目文件夹不存在或宿主无法访问。"); });
    const check = (path: string) => {
      controlPlane().identity.assertAuthority(identity);
      if (findProject(id)?.path !== project.path) throw new HttpError(403, "项目访问权限已变更。");
      const expected = join(root, ...segments(path));
      try {
        const actual = serverFilePath(root, path);
        if (pathsEqual(actual, expected)) return actual;
      } catch { /* An inaccessible path or link is never opened. */ }
      throw new HttpError(404, "文件或文件夹不存在，或无法访问。");
    };
    const result = await use(async path => {
      const resource = check(path);
      await enforceExecutionAsync({ projectDir: project.path, source: "system", capability: "file-read", operation: "bot.attachment.read", resourceKind: "path", resource });
      return check(path);
    });
    controlPlane().identity.assertAuthority(identity);
    if (findProject(id)?.path !== project.path) throw new HttpError(403, "项目访问权限已变更。");
    return result;
  } finally { lease.release(); }
}

export async function prepareBotChatMessage(project: string | null, text: string, uploadedPaths: string[], uploaded: TaskFile[]) {
  const { message, paths } = splitInlineFileReferences(text);
  const refs = [...new Set([...uploadedPaths, ...paths].map(path => path.replaceAll("\\", "/").replace(/^\.\//, "")))];
  const attachments = await readBotProjectAttachments(project, refs, uploaded);
  return { text: message || "请查看我发送的附件。", attachments };
}

async function readBotProjectAttachments(project: string | null, paths: readonly string[], uploaded: TaskFile[]) {
  if (!paths.length) return uploaded;
  if (!project) throw new HttpError(400, "请选择附件所在的项目。");
  if (paths.length + uploaded.length > maxBotFileCount)
    throw new HttpError(400, `最多发送 ${maxBotFileCount} 个附件。`);
  return withProjectFiles(project, async open => {
    const files = [...uploaded], key = (name: string) => name.normalize("NFC").toLowerCase();
    const names = new Set(files.map(file => key(file.name)));
    let remaining = maxBotInputBytes - files.reduce((bytes, file) => bytes + file.content.byteLength, 0);
    for (const path of paths) {
      const name = segments(path).at(-1);
      if (!name || !isBotAttachmentName(name)) throw new HttpError(400, "附件名称无效。");
      const target = await open(path);
      const content = await readOrdinarySnapshot(target, remaining).catch(() => {
        throw new HttpError(400, `无法读取「${name}」：文件已更改、不是普通文件或超过附件大小限制。`);
      });
      remaining -= content.byteLength;
      let unique = name;
      for (let n = 2; names.has(key(unique)); n++) {
        const prefix = `${n}-`, dot = name.lastIndexOf("."), suffix = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
        let stem = Array.from(suffix ? name.slice(0, -suffix.length) : name);
        while (!isBotAttachmentName(prefix + stem.join("") + suffix)) stem = stem.slice(0, -1);
        unique = prefix + stem.join("") + suffix;
      }
      names.add(key(unique));
      files.push({ name: unique, content });
    }
    return files;
  });
}
