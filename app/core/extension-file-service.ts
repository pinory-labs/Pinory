import type { createFilePaths } from "../../resources/extension-runtime/file-paths.ts";
import { parseSharedFileReference } from "../../resources/extension-runtime/file-references.mjs";
import { basename, dirname } from "node:path";
import { controlPlane } from "./control-plane/index.ts";
import { connectionNativePath } from "./file-connection-execution.ts";
import { findFileConnection } from "./file-connections.ts";
import { pathKey } from "./path-utils.ts";
import { workspaceAccess } from "./workspace-access.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import type { NativeExecutionSources } from "./system/native-source-view.ts";
import type { PinoryHostApi } from "../../resources/extension-runtime/host-api-contract.ts";
import type { ExecutionRequest } from "./execution-policy.ts";

type PathRequest = Parameters<PinoryHostApi["files"]["path"]>[0];
type ConnectionOptions = Parameters<typeof connectionNativePath>[0];
function validateRequest(value: PathRequest): void {
  if (!value || (value.direction !== "native" && value.direction !== "reference") || !Array.isArray(value.paths)
    || value.paths.length > 1000 || value.paths.some(path => typeof path !== "string")) throw new Error("Invalid extension file path request");
}

/** Direct host callers have no execution-owned mount capability. */
export async function resolveHostExtensionPaths(binding: {
  projectDir: string; extensionId: string; extensionKind: "app" | "plugin";
  filePaths(): ReturnType<typeof createFilePaths>; hostFilesystem: boolean;
  authorize(request: ExecutionRequest): Promise<unknown>;
}, value: PathRequest): Promise<{ paths: string[] }> {
  validateRequest(value);
  const { projectDir, extensionId, extensionKind, hostFilesystem, authorize } = binding;
  const filePaths = binding.filePaths();
  return {
    paths: await Promise.all(value.paths.map(async path => {
      if (parseSharedFileReference(path) && value.direction === "native") {
        if (!hostFilesystem) throw Object.assign(new Error("Native shared paths must be requested from the bound execution"), { code: "SOURCE_UNSUPPORTED" });
        const original = workspaceAccess.resolveFileReference(projectDir, path, true);
        await authorize({
          projectDir, source: extensionKind, extensionId, extensionKind,
          capability: "file-read", resourceKind: "path", resource: original, operation: "files.path.native"
        });
        return original;
      }
      const pathOnHost = filePaths.hostPath(path);
      if (value.direction === "reference" && hostFilesystem)
        return workspaceAccess.fileReference(projectDir, pathOnHost, { extensionId, extensionKind });
      return value.direction === "native" ? filePaths.nativePath(pathOnHost) : filePaths.referencePath(pathOnHost);
    }))
  };
}
/** A host-issued execution binding. No roots or identity come from the transport payload. */
export type ExtensionFileBinding = {
  projectDir: string; extensionId: string; extensionKind: "app" | "plugin";
  filesystem: "host" | "mapped";
  filePaths: ReturnType<typeof createFilePaths>;
  hostPath(path: string): string;
  nativeSources?: NativeExecutionSources;
  connectionOptions: Omit<ConnectionOptions, "authorize"> & {
    authorize(request: Omit<ExecutionRequest, "projectDir" | "source">, signal?: AbortSignal): Promise<AuthorizedExecution>;
  };
  bindNativeGrants(value: AuthorizedExecution): void;
  revoked(): boolean;
  retire(): void;
};

/** Resolve references in the bound filesystem; transport only supplies direction and paths. */
export async function resolveBoundExtensionPaths(binding: ExtensionFileBinding, value: PathRequest): Promise<{ paths: string[] }> {
  const { projectDir, extensionId, extensionKind, filesystem, filePaths, hostPath, nativeSources, connectionOptions, bindNativeGrants, retire } = binding;
  const { signal, authorize } = connectionOptions;
  validateRequest(value);
  return {
    paths: await Promise.all(value.paths.map(async (path: string) => {

      const nativeReference = nativeSources?.reference(path);
      if (nativeReference) {
        if (findFileConnection(projectDir, nativeReference)) {
          const native = await connectionNativePath(connectionOptions, nativeReference);
          if (native === undefined) throw new Error('Native file source is unavailable');
          return value.direction === 'reference' ? nativeReference : native;
        }
        workspaceAccess.resolveFileReference(projectDir, nativeReference, true);
        return value.direction === 'reference' ? nativeReference : path;
      }
      const shared = parseSharedFileReference(path);
      if (shared && value.direction === 'native') {
        const remote = await connectionNativePath(connectionOptions, path); if (remote !== undefined) return remote;
        // The bound execution owns the view. The extension cannot supply
        // roots, access flags, credentials, owner IDs or mount targets.
        const original = workspaceAccess.resolveFileReference(projectDir, path, true);
        const resource = controlPlane().shares.find(shared.id)?.resource;
        if (!resource) throw new Error('Shared source is unavailable');
        const member = resource.participants.find(member => pathKey(member.projectPath) === pathKey(projectDir) && member.state === 'accepted');
        if (!member) throw new Error('Shared source is not accepted');
        const readAuthorization = await authorize({ capability: 'file-read', resourceKind: 'path', resource: resource.path, operation: 'files.path.native' }, signal);
        const writeAuthorization = member.access === 'edit' ? await authorize({ capability: 'file-write', resourceKind: 'path', resource: resource.path, operation: 'files.path.native' }, signal) : undefined;
        if (!nativeSources) {
          if (filesystem === 'host') return original;
          throw Object.assign(new Error('This execution does not support native shared directories'), { code: 'SOURCE_UNSUPPORTED' });
        }
        bindNativeGrants(readAuthorization);
        if (writeAuthorization) bindNativeGrants(writeAuthorization);
        if (binding.revoked()) throw new Error('Native file authorization was revoked');
        const root = await nativeSources.mount({
          id: resource.id, revision: resource.revision,
          root: resource.type === 'file' ? dirname(resource.path) : resource.path,
          ...(resource.type === 'file' ? { fileName: basename(resource.path) } : {}), access: member.access
        }, signal);
        // Acceptance/revision can change while system I/O is pending.
        const fresh = controlPlane().shares.find(shared.id)?.resource;
        if (!fresh || fresh.revision !== resource.revision || workspaceAccess.resolveFileReference(projectDir, path, true) !== original) {
          retire(); throw new Error('Shared source changed during connection');
        }
        return shared.relativePath ? root + '/' + shared.relativePath : root;
      }
      const hostPathValue = filePaths.hostPath(path);
      const executionPath = filePaths.nativePath(hostPathValue);
      const authorizedHostPath = hostPath(executionPath);
      if (value.direction === 'reference' && filesystem === 'host')
        return workspaceAccess.fileReference(projectDir, authorizedHostPath, { extensionId: extensionId, extensionKind });
      return value.direction === "native" ? filePaths.nativePath(authorizedHostPath) : filePaths.referencePath(authorizedHostPath);
    }))
  };
}
