import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, writeSync, fsyncSync, ftruncateSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { agentDir } from "../paths.ts";
import type { AppDefinition } from "../../shared/apps.ts";
import type { PlatformFile } from "../../../resources/extension-runtime/platform-contract.ts";
const maxBytes = 15 * 1024 * 1024;
const version = (data: Buffer) => createHash("sha256").update(data).digest("hex");
export function projectFilePath(root: string, value: unknown, allowMissing = false) {
  if (typeof value !== "string" || value.length > 1000 || value.includes("\0") || value.includes(":") || value.includes("\\") || value.startsWith("/") || value.split("/").some(p => p === ".." || p === "" || p === ".")) throw new Error("请选择项目内的文件");
  const base = realpathSync(root), target = resolve(base, value), child = relative(base, target);
  if (!child || child.startsWith(`..${sep}`) || child === ".." || resolve(target) === base) throw new Error("文件超出项目范围");
  let current = base;
  const parts = child.split(sep);
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]!);
    try { if (lstatSync(current).isSymbolicLink()) throw new Error("请选择普通文件或目录，不能使用链接"); }
    catch (error) { if (allowMissing && i === parts.length - 1 && (error as NodeJS.ErrnoException).code === "ENOENT") return target; throw error; }
  }
  return target;
}
export async function appProjectFiles(input: { projectDir: string; definition: AppDefinition; action: unknown; path?: unknown; contentBase64?: unknown; expectedVersion?: unknown }, signal?: AbortSignal) {
  if (input.definition.directoryAccess === "data") throw new Error("此应用只能访问自己的数据，不能访问项目文件");
  const isList = input.action === "list", write = input.action === "save";
  if (!isList && !write && input.action !== "read") throw new Error("不支持的文件操作");
  const path = isList && (input.path === undefined || input.path === "") ? realpathSync(input.projectDir) : projectFilePath(input.projectDir, input.path, write);
  const authorize = createExtensionAuthorizer({ cwd: input.projectDir, agentDir, extensionKind: "app", extensionId: input.definition.packageId });
  await authorize({ projectDir: input.projectDir, source: "app", capability: write ? "file-write" : "file-read", resourceKind: "path", resource: path,
    operation: `app.files.${input.action}`, signal });
  signal?.throwIfAborted();
  // Recheck after an approval may have waited for the user.
  if (path !== realpathSync(input.projectDir)) projectFilePath(input.projectDir, input.path, write);
  if (isList) {
    const entries = readdirSync(path, { withFileTypes: true }).filter(entry => !entry.isSymbolicLink()).sort((a,b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    return { entries: entries.slice(0, 1000).map(entry => ({ name: entry.name, directory: entry.isDirectory(), path: [input.path, entry.name].filter(Boolean).join("/") })), truncated: entries.length > 1000 };
  }
  if (write) {
    if (typeof input.contentBase64 !== "string" || input.contentBase64.length > Math.ceil(maxBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.contentBase64)) throw new Error("文件内容不正确或超过 15 MB");
    const bytes = Buffer.from(input.contentBase64, "base64");
    let fd: number;
    if (input.expectedVersion === undefined) fd = openSync(path, "wx", 0o600);
    else {
      if (typeof input.expectedVersion !== "string") throw new Error("覆盖文件需要提供打开时的版本");
      fd = openSync(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
    }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("请选择普通文件");
      if (input.expectedVersion !== undefined && (stat.size > maxBytes || version(readFileSync(fd)) !== input.expectedVersion)) throw new Error("文件已被其它操作修改，请重新打开后再保存");
      for (let offset = 0; offset < bytes.length;) offset += writeSync(fd, bytes, offset, bytes.length - offset, offset);
      ftruncateSync(fd, bytes.length); fsyncSync(fd);
    } finally { closeSync(fd); }
    return { status: "saved", path: input.path, version: version(bytes) };
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("请选择不超过 15 MB 的普通文件");
    const bytes = readFileSync(fd);
    if (bytes.length > maxBytes) throw new Error("文件超过 15 MB");
    return { file: { name: path.split(/[\\/]/).at(-1)!, path: String(input.path), mimeType: "application/octet-stream", size: bytes.length, contentBase64: bytes.toString("base64"), version: version(bytes) } satisfies PlatformFile };
  } finally { closeSync(fd); }
}
