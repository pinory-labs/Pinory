import { readdirSync, statSync } from "node:fs";
import { contentType } from "../../../resources/extension-runtime/http.ts";
import { discoverApps } from "./registry.ts";
import { appOpensFile, fileAssociationType } from "../../shared/file-associations.ts";
import { readFileAssociations } from "./file-associations.ts";
import { basename, join } from "node:path";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { agentDir } from "../paths.ts";
import type { AppDefinition } from "../../shared/apps.ts";
import { createExtensionHostApi } from "../extension-host-api.ts";
import { workspaceAccess, type WorkspaceFileIdentity, type WorkspaceFileReferenceContext } from "../workspace-access.ts";
import { findExtensionResource } from "../extension-index.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import { isHostPrivatePath } from "../security/host-private-files.ts";
import type { ExecutionRequest } from "../execution-policy.ts";
export class AppFileAuthority {
  readonly identity: WorkspaceFileIdentity;
  private readonly projectDir: string;
  private readonly authorizeRequest: ReturnType<typeof createExtensionAuthorizer>;

  constructor(projectDir: string, resource: Pick<ExtensionResource, "manifest" | "scope" | "path">) {
    this.projectDir = projectDir;
    this.identity = { extensionId: resource.manifest.id, extensionKind: "app", extensionAgentDir: agentDir,
      extensionDataScopes: resource.manifest.dataScopes ?? ["project"], extensionInstallationScope: resource.scope };
    this.authorizeRequest = createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionKind: "app",
      extensionId: resource.manifest.id, expectedPath: resource.path });
  }

  references(): WorkspaceFileReferenceContext {
    return workspaceAccess.fileReferenceContext(this.projectDir, this.identity);
  }

  resolve(references: WorkspaceFileReferenceContext, value: unknown, allowMissing = false) {
    if (typeof value !== "string") throw new Error("文件引用无效");
    const path = references.resolve(value, allowMissing);
    if (isHostPrivatePath(path)) throw new Error("应用不可访问宿主私有文件");
    return path;
  }

  request(path: string, capability: "file-read" | "file-write", operation: string, signal?: AbortSignal): ExecutionRequest {
    return { ...this.identity, extensionDataScopes: [...this.identity.extensionDataScopes!], projectDir: this.projectDir,
      source: "app", capability, resourceKind: "path", resource: path, operation, signal };
  }

  authorize(request: ExecutionRequest) { return this.authorizeRequest(request); }
}

export async function appProjectFiles(input: { projectDir: string; definition: AppDefinition; action: unknown; path?: unknown }, signal?: AbortSignal) {
  if (input.action !== "locations" && input.action !== "list" && input.action !== "inspect") throw new Error("不支持的文件操作");
  const hostFiles = () => createExtensionHostApi({cwd:input.projectDir,extensionKind:"app",extensionId:input.definition.packageId}).files;
  const resource = findExtensionResource({ cwd: input.projectDir, agentDir, kind: "app", id: input.definition.packageId });
  if (!resource || resource.error) throw new Error("应用不可用");
  const authority = new AppFileAuthority(input.projectDir, resource);
  const references = authority.references();
  if(input.action==="locations")return await hostFiles().request({action:"locations"}) as {locations: Array<{id:string;name:string;path:string;type:string;access:string}>};
  const requested = input.path ?? (input.action === "list" ? "" : undefined);
  const path = authority.resolve(references, requested);
  await authority.authorize(authority.request(path, "file-read", "app.files." + input.action, signal));
  signal?.throwIfAborted();
  if (authority.resolve(authority.references(), requested) !== path) throw new Error("文件位置已变化，请重试");
  if (input.action === "inspect") {
    const stats = statSync(path);
    if (!stats.isFile() && !stats.isDirectory()) throw new Error("请选择普通文件或文件夹");
    const file = { name: basename(path), mimeType: contentType(path).split(";")[0]!, type: stats.isDirectory() ? "folder" as const : "file" as const };
    const targets = discoverApps(input.projectDir).filter(app => app.enabled && app.available && appOpensFile(app, file));
    const associations = readFileAssociations(input.projectDir);
    const associationType = fileAssociationType(file, [...Object.keys(associations), ...targets.flatMap(app => app.fileTypes ?? [])]);
    return { ...file, path: references.reference(path), size: stats.size, associationType, defaultKey: associations[associationType],
      targets: targets.map(({ key, label }) => ({ key, label })) };
  }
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
  return { path: references.reference(path), entries: entries.map(entry => ({ name: entry.name, directory: entry.isDirectory(), path: references.reference(join(path, entry.name)) })), truncated: allCandidates.length > 1000 };
}
