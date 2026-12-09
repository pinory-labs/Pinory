import { constants, closeSync, fstatSync, openSync, readFileSync, readdirSync, statSync } from "node:fs";
import { contentType } from "../../../resources/extension-runtime/http.ts";
import { discoverApps } from "./registry.ts";
import { appOpensFile, fileAssociationType } from "../../shared/file-associations.ts";
import { readFileAssociations } from "./file-associations.ts";
import { notifyExtensionDataChanged } from "../extension-data-events.ts";
import { basename, join } from "node:path";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { agentDir } from "../paths.ts";
import type { AppDefinition } from "../../shared/apps.ts";
import type { PlatformFile } from "../../../resources/extension-runtime/platform-contract.ts";
import { serverFilePath, fileVersion } from "../../../resources/extension-runtime/server-files.ts";
import { createExtensionHostApi } from "../extension-host-api.ts";
import { workspaceAccess, type WorkspaceFileIdentity, type WorkspaceFileReferenceContext } from "../workspace-access.ts";
import { findExtensionResource } from "../extension-index.ts";
export { serverFilePath as projectFilePath } from "../../../resources/extension-runtime/server-files.ts";
const maxBytes = 15 * 1024 * 1024;
const appReference = (references: WorkspaceFileReferenceContext, path: string) => references.reference(path);
const appPath = (projectDir: string, path: unknown, references: WorkspaceFileReferenceContext, allowMissing = false) =>
  serverFilePath(projectDir, references.resolve(typeof path === "string" ? path : "", allowMissing), allowMissing);
export async function appProjectFiles(input: { projectDir: string; definition: AppDefinition; action: unknown; path?: unknown; contentBase64?: unknown; expectedVersion?: unknown }, signal?: AbortSignal) {
  const hostFiles = () => createExtensionHostApi({cwd:input.projectDir,extensionKind:"app",extensionId:input.definition.packageId}).files;
  const resource = findExtensionResource({ cwd: input.projectDir, agentDir, kind: "app", id: input.definition.packageId });
  if (!resource || resource.error) throw new Error("应用不可用");
  const identity: WorkspaceFileIdentity = { extensionId: resource.manifest.id, extensionKind: "app", extensionAgentDir: agentDir,
    extensionDataScopes: resource.manifest.dataScopes ?? ["project"], extensionInstallationScope: resource.scope };
  const references = workspaceAccess.fileReferenceContext(input.projectDir, identity);
  if(input.action==="locations")return await hostFiles().request({action:"locations"}) as {locations: Array<{id:string;name:string;path:string;type:string;access:string}>};
  const isList = input.action === "list", write = input.action === "save";
  if (!isList && !write && input.action !== "read" && input.action !== "inspect") throw new Error("不支持的文件操作");
  const requested = input.path ?? (isList ? "" : undefined);
  const path = appPath(input.projectDir, requested, references, write);
  const authorize = createExtensionAuthorizer({ cwd: input.projectDir, agentDir, extensionKind: "app", extensionId: input.definition.packageId });
  if (!write) await authorize({ projectDir: input.projectDir, source: "app", capability: "file-read", resourceKind: "path", resource: path, operation: "app.files." + input.action, signal });
  signal?.throwIfAborted();
  if (appPath(input.projectDir, requested, references, write) !== path) throw new Error("文件位置已变化，请重试");
  if (input.action === "inspect") {
    const stats = statSync(path);
    if (!stats.isFile() && !stats.isDirectory()) throw new Error("请选择普通文件或文件夹");
    const file = { name: basename(path), mimeType: contentType(path).split(";")[0]!, type: stats.isDirectory() ? "folder" as const : "file" as const };
    const targets = discoverApps(input.projectDir).filter(app => app.enabled && app.available && appOpensFile(app, file));
    const associations = readFileAssociations(input.projectDir);
    const associationType = fileAssociationType(file, [...Object.keys(associations), ...targets.flatMap(app => app.fileTypes ?? [])]);
    return { ...file, path: appReference(references, path), size: stats.size, associationType, defaultKey: associations[associationType],
      targets: targets.map(({ key, label, icon }) => ({ key, label, icon })) };
  }
  if (isList) {
    const allCandidates = readdirSync(path, { withFileTypes: true }).filter(entry => !entry.isSymbolicLink())
      .sort((a,b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const candidates = allCandidates.slice(0, 1000);
    const readable = new Set<string>();
    for (let offset = 0; offset < candidates.length; offset += 500) {
      const result = await hostFiles().request({ action: "inspect", paths: candidates.slice(offset, offset + 500).map(entry => join(path, entry.name)) }) as {
        entries: Array<{ path: string; canRead: boolean }>;
      };
      for (const entry of result.entries) if (entry.canRead) readable.add(entry.path);
    }
    const entries = candidates.filter(entry => readable.has(join(path, entry.name)));
    return { path: appReference(references, path), entries: entries.map(entry => ({ name: entry.name, directory: entry.isDirectory(), path: appReference(references, join(path, entry.name)) })), truncated: allCandidates.length > 1000 };
  }
  if (write) {
    if (typeof input.contentBase64 !== "string" || input.contentBase64.length > Math.ceil(maxBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.contentBase64)) throw new Error("文件内容无效或超过 15 MB");
    if (input.expectedVersion !== undefined && typeof input.expectedVersion !== "string") throw new Error("覆盖文件需要打开时的版本");
    const bytes = Buffer.from(input.contentBase64, "base64");
    const {withSecurityContext,currentSecurityContext}=await import("../security/context.ts");
    await withSecurityContext({...currentSecurityContext(),projectDir:input.projectDir,signal},()=>hostFiles().request({action:"commit",path,contentBase64:input.contentBase64 as string,expectedVersion:input.expectedVersion as string|undefined}));
    notifyExtensionDataChanged({ projectDir: input.projectDir, extensionId: input.definition.packageId, extensionKind: "app", sharedFiles: true });
    return { status: "saved", path: appReference(references, path), version: fileVersion(bytes) };
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("请选择不超过 15 MB 的普通文件");
    const bytes = readFileSync(fd);
    if (bytes.length > maxBytes) throw new Error("文件超过 15 MB");
    return { file: { name: basename(path), path: appReference(references, path), mimeType: contentType(path).split(";")[0]!, size: bytes.length, contentBase64: bytes.toString("base64"), version: fileVersion(bytes) } satisfies PlatformFile };
  } finally { closeSync(fd); }
}
