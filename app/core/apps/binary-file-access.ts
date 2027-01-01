import { randomBytes } from "node:crypto";
import { dirname, isAbsolute } from "node:path";
import { currentRequestIdentity, type RequestIdentity } from "../request-identity.ts";
import { getAppConnection } from "./service.ts";
import { BinaryFileError, staleBinaryFile, unsupportedBinaryOverwrite, unsupportedBinaryPlatform, unsupportedBinaryStorage } from "../security/binary-storage.ts";
import { localBinaryStorage } from "../security/local-binary-storage.ts";
import { AppFileAuthority } from "./platform-files.ts";
import { assertProjectRunnable, currentProjectExecutionGeneration } from "../project-execution-gate.ts";
import { readProjectSecuritySettings } from "../project-store.ts";
import { fileTransferPermission } from "../security/file-transfer-permission.ts";
import { controlPlane } from "../control-plane/index.ts";
import { sharedRootIdentity } from "../workspace-access.ts";
import { findFileConnection, trackFileConnectionDownload } from "../file-connections.ts";
import { FileConnectionAuthority, fileConnectionPermissions } from "../file-connection-execution.ts";
import { normalizeProjectPath, parseExtensionDataReference, parseSharedFileReference } from "../../../resources/extension-runtime/file-references.mjs";
import { ServerFilePathError } from "../../../resources/extension-runtime/server-files.ts";

type Transfer = {
  mode: "read" | "write";
  reference: string;
  version?: string;
  identity: RequestIdentity;
  connection: ReturnType<typeof getAppConnection>;
  expires: number;
  generation: number;
};
type Admission = Omit<Transfer, "mode" | "expires"> & { mode: Transfer["mode"] | "inspect" | "download" };
const versionPattern = /^bin1-[a-f0-9]{64}$/;
const invalidTicket = () => new BinaryFileError(404, "FILE_TRANSFER_UNAVAILABLE", "文件传输请求无效或已过期");
const invalidReference = () => new BinaryFileError(400, "FILE_REQUEST_INVALID", "文件引用或二进制文件版本无效");
const ticketLifetimeMs = 30_000;

class AppFileAccess {
  private pending = new Map<string, Transfer>();

  private admit(connection: Transfer["connection"], mode: Admission["mode"], path: unknown, version: unknown): Admission {
    const storage = mode === "download" ? undefined : localBinaryStorage();
    if (mode !== "download" && !storage) throw unsupportedBinaryPlatform();
    const identity = currentRequestIdentity();
    if (!identity?.ownerSessionId || identity.ownerSessionId !== connection.ownerSessionId || identity.access?.delivery)
      throw invalidTicket();
    if (typeof path !== "string" || !path || path.length > 4096 || path.startsWith("\\")
      || (version !== undefined && (typeof version !== "string" || !versionPattern.test(version)))) {
      throw invalidReference();
    }
    let reference: string;
    try {
      reference = parseSharedFileReference(path) || parseExtensionDataReference(path) ? path : normalizeProjectPath(path);
    } catch { throw invalidReference(); }
    if (mode === "write" && version !== undefined && !storage?.canOverwrite) throw unsupportedBinaryOverwrite();
    return { mode, reference, version, identity, connection, generation: currentProjectExecutionGeneration(connection.projectDir) };
  }

  inspect(connection: Transfer["connection"], path: unknown, signal: AbortSignal) {
    return this.access(this.admit(connection, "inspect", path, undefined), signal);
  }

  download(connection: Transfer["connection"], path: string, signal: AbortSignal) {
    const transfer = this.admit(connection, "download", path, undefined);
    const checkSession = this.sessionGuard(transfer, signal);
    checkSession();
    getAppConnection(connection.token);
    const { projectDir } = connection;
    const shared = parseSharedFileReference(transfer.reference);
    if (!shared) throw invalidReference();
    const source = findFileConnection(projectDir, shared.id);
    if (!source) return { type: "local" as const, ...this.access(transfer, signal) };
    if (readProjectSecuritySettings(projectDir).executionMode !== "project-isolated")
      throw new BinaryFileError(501, "FILE_SOURCE_UNSUPPORTED", "服务器文件下载需要项目隔离环境");
    if (!shared.relativePath || shared.relativePath.split("/").some(part => [".pi", ".git"].includes(part.toLowerCase())))
      throw invalidReference();
    const connectionAuthority = new FileConnectionAuthority(projectDir, source, signal);
    const authority = new AppFileAuthority(projectDir, connection.view.resource);
    const changed = () => new BinaryFileError(403, "FILE_PERMISSION_CHANGED", "服务器连接或文件访问权限已变化");
    return { type: "remote" as const, projectDir, path: shared.relativePath, signal,
      async authorize() {
        const checks: Array<() => boolean> = [];
        for (const permission of fileConnectionPermissions(source, false)) {
          checkSession();
          connectionAuthority.assertCurrent();
          const request = { ...authority.request(permission.resource, "file-read", permission.operation, signal), ...permission };
          const approval = await authority.authorize(request);
          const network = approval.result.snapshot.effectiveConstraints.network;
          if (permission.capability === "network-access" && (network === "deny" || network === "proxy"))
            throw new BinaryFileError(403, "FILE_ACCESS_DENIED", "此项目策略不允许直连文件服务器");
          checks.push(fileTransferPermission(request, approval));
        }
        return () => {
          checkSession();
          try { connectionAuthority.assertCurrent(); } catch { throw changed(); }
          if (checks.some(check => !check())) throw changed();
        };
      },
      track: (controller: AbortController) => trackFileConnectionDownload(source, controller),
      bind: (verify: () => void) => connectionAuthority.bind("read", false, verify),
    };
  }

  issue(connection: Transfer["connection"], input: { mode: unknown; path: unknown; version?: unknown }) {
    if (input.mode !== "read" && input.mode !== "write") throw invalidReference();
    const admission = this.admit(connection, input.mode, input.path, input.version);
    let owned = 0;
    for (const [key, transfer] of this.pending) {
      if (transfer.expires <= Date.now() || transfer.connection.controller.signal.aborted) this.pending.delete(key);
      else if (transfer.connection === connection) owned++;
    }
    if (owned >= 4 || this.pending.size >= 128)
      throw new BinaryFileError(429, "FILE_TRANSFER_BUSY", "文件传输繁忙，请稍后重试");
    const ticket = randomBytes(24).toString("base64url");
    this.pending.set(ticket, { ...admission, mode: input.mode, expires: Date.now() + ticketLifetimeMs });
    return { ticket };
  }

  consume(ticket: unknown, mode: Transfer["mode"]) {
    if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(ticket)) throw invalidTicket();
    const transfer = this.pending.get(ticket);
    if (!transfer || transfer.mode !== mode) throw invalidTicket();
    this.pending.delete(ticket);
    if (transfer.expires <= Date.now() || transfer.connection.controller.signal.aborted) throw invalidTicket();
    return transfer;
  }

  private sessionGuard(transfer: Admission, signal: AbortSignal) {
    const { connection, identity } = transfer;
    return () => {
      signal.throwIfAborted();
      assertProjectRunnable(connection.projectDir);
      const session = controlPlane().identity.authenticateSession(identity.ownerSessionId!);
      if (!session || session.userId !== identity.userId || session.provider !== identity.provider || session.access?.delivery
        || (session.provider === "oidc" && !session.projectIds?.includes(connection.projectId))
        || controlPlane().projects.find(connection.projectId)?.path !== connection.projectDir
        || transfer.generation !== currentProjectExecutionGeneration(connection.projectDir)) throw invalidTicket();
    };
  }

  access(transfer: Admission, signal: AbortSignal) {
    const { connection, reference, mode } = transfer;
    const checkSession = this.sessionGuard(transfer, signal);
    checkSession();
    getAppConnection(connection.token);
    const projectDir = connection.projectDir;
    const authority = new AppFileAuthority(projectDir, connection.view.resource);
    const references = authority.references();
    const reading = mode === "read" || mode === "download";
    const allowMissing = !reading;
    const shared = parseSharedFileReference(reference);
    const share = shared && controlPlane().shares.find(shared.id)?.resource;
    if (mode === "download" && !share) {
      throw new BinaryFileError(403, "FILE_ACCESS_DENIED", "共享引用无效，或当前应用无权访问");
    }
    const resolve = (scope = authority.references()) => authority.resolve(scope, reference, allowMissing);
    let path: string;
    try { path = resolve(references); }
    catch (error) {
      if (error instanceof ServerFilePathError) throw error;
      throw new BinaryFileError(403, "FILE_ACCESS_DENIED", "文件引用无效，或当前应用无权访问");
    }
    const stablePath = mode === "download" ? reference : references.reference(path);
    if (isAbsolute(stablePath)) throw unsupportedBinaryStorage();
    // Save only to an ordinary project path for this adapter; never turn a
    // share or an extension-data reference into a project write by conversion.
    if (!reading && (/^pinory-(?:data|share):\/\//i.test(reference) || /^pinory-(?:data|share):\/\//i.test(stablePath)))
      throw unsupportedBinaryStorage();
    const request = authority.request(path, mode === "write" ? "file-write" : "file-read",
      mode === "write" ? "workspace.commit" : mode === "inspect" ? "app.files.inspect" : mode === "download" ? "workspace.readBinary" : "app.files.read", signal);
    return { projectDir, path, stablePath, signal, authorize: async () => {
      const allowed = fileTransferPermission(request, await authority.authorize(request));
      return () => {
        checkSession();
        if (share && controlPlane().shares.find(share.id)?.resource.revision !== share.revision)
          throw new BinaryFileError(403, "FILE_PERMISSION_CHANGED", "共享访问权限已变化");
        try { if (resolve() !== path) throw staleBinaryFile(); }
        catch { throw staleBinaryFile(); }
        if (!allowed()) throw new BinaryFileError(403, "FILE_PERMISSION_CHANGED", "文件访问权限已变化");
      };
    }, ...(share ? { anchor: {
      path: share.type === "folder" ? share.path : dirname(share.path),
      matches: (stat: Parameters<typeof sharedRootIdentity>[0]) => sharedRootIdentity(stat) === share.rootIdentity,
    } } : {}) };
  }
}

export const appFileAccess = new AppFileAccess();
export { BinaryFileError };
