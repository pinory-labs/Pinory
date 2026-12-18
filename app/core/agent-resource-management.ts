import { copyFileSync, constants, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { agentDir, resourceSkillsDir } from "./paths.ts";
import { extensionInstallations } from "./extension-installations.ts";
import { isPackageCodePath } from "./extension-code.ts";
import { enforceExecutionAsync, previewExecution } from "./execution-policy.ts";
import { importManagedResource } from "./extension-lifecycle-coordinator.ts";
import { previewResourceImport, type ResourceImportKind, type ResourceImportScope } from "./resource-import.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { canonicalPath, pathInside } from "./security/resources.ts";
import { assertResourceScopeAllowed } from "./resource-scope.ts";
import { serverFilePath } from "../../resources/extension-runtime/server-files.ts";

export type AgentResourceOperation = {
  action: "list" | "export" | "preview" | "install";
  kind?: ResourceImportKind;
  scope?: ResourceImportScope;
  sourcePath?: string;
  installedPath?: string;
  destination?: string;
  contents?: "light" | "bundled";
  target?: string;
  offline?: boolean;
  overwrite?: boolean;
};
type Caller = { projectDir: string; sessionId?: string; signal?: AbortSignal };
type Installation = { kind: ResourceImportKind; scope: "system" | ResourceImportScope; path: string };

function request(caller: Caller, capability: "file-read" | "file-write", resource: string, logical = false) {
  return { ...caller, source: "pi" as const, capability, operation: "resource.manage", resource,
    ...(logical ? { resourceKind: "generic" as const } : {}) };
}

function installations(projectDir: string, kind?: ResourceImportKind): Installation[] {
  const result: Installation[] = [];
  for (const item of kind ? [kind] : ["app", "plugin", "skill"] as const) {
    if (item !== "skill") result.push(...extensionInstallations(projectDir, agentDir, item).map(value => ({ ...value, kind: item })));
    else for (const [root, scope] of [[resourceSkillsDir, "system"], [join(agentDir, "skills"), "global"], [join(projectDir, ".pi/skills"), "project"]] as const) {
      if (!existsSync(root)) continue;
      if (lstatSync(root).isSymbolicLink()) throw new Error("Skill 安装目录不能是符号链接");
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const path = join(root, entry.name);
        if (entry.isDirectory() && existsSync(join(path, "SKILL.md")) && lstatSync(join(path, "SKILL.md")).isFile()
          || entry.isFile() && extname(entry.name).toLowerCase() === ".md") result.push({ kind: item, scope, path });
      }
    }
  }
  return result;
}

/** Maintenance only: no scan, copy, package execution or model request at session startup. */
export async function manageAgentResource(caller: Caller, args: AgentResourceOperation): Promise<unknown> {
  const parent = currentSecurityContext();
  if (parent && canonicalPath(parent.projectDir) !== canonicalPath(caller.projectDir)) throw new Error("不能跨越当前授权项目安装扩展");
  if (parent?.extensionCallId || parent?.chain?.some(item => ["app", "plugin", "skill"].includes(item.kind))) {
    throw new Error("安装与更新仅供项目 Agent 使用，App 和插件不能借此安装或替换代码");
  }
  if (args.kind && !["app", "plugin", "skill"].includes(args.kind)) throw new Error("资源类型无效");
  if (args.scope && !["project", "global"].includes(args.scope)) throw new Error("安装范围无效");
  caller = { ...caller, signal: caller.signal && parent?.signal ? AbortSignal.any([caller.signal, parent.signal]) : caller.signal ?? parent?.signal };
  return withSecurityContext({ ...parent, projectDir: caller.projectDir, sessionId: caller.sessionId ?? parent?.sessionId,
    signal: caller.signal }, async () => {
    caller.signal?.throwIfAborted();
    if (args.action === "list") {
      await enforceExecutionAsync(request(caller, "file-read", "installed-resources", true));
      const values = installations(caller.projectDir, args.kind);
      return { installations: values.slice(0, 200), total: values.length, truncated: values.length > 200 };
    }
    if (args.action === "export") return exportInstalled(caller, args);
    if (args.action !== "preview" && args.action !== "install") throw new Error("资源操作无效");
    if (!args.kind || !args.sourcePath?.trim()) throw new Error("请提供资源类型和项目中的来源路径");
    const sourcePath = serverFilePath(caller.projectDir, args.sourcePath);
    await validateReadableSource(caller, sourcePath, args.kind);
    // Recheck only metadata inputs before each manifest parse. The copy filter
    // checks every actual file again; repeated full dependency scans are unnecessary.
    const validateSource = () => validateSourceHeaders(caller, sourcePath, args.kind!);
    const scope = args.scope ?? "project";
    assertResourceScopeAllowed(caller.projectDir, scope, "资源安装");
    const options = { projectDir: caller.projectDir, kind: args.kind, scope, sourcePath, offline: args.offline === true };
    const preview = previewResourceImport(options);
    if (args.action === "preview") {
      if (!options.offline) return preview;
      const { offlineImportReport } = await import("./offline-import.ts");
      return { ...preview, offline: await offlineImportReport(caller.projectDir, preview, caller.signal) };
    }
    // The host derives the exact installation target. This is an fs.write operation,
    // not a caller-supplied path exception or an authenticated browser HTTP request.
    await enforceExecutionAsync(request(caller, "file-write", `${scope}:${args.kind}:${preview.id}`, true));
    caller.signal?.throwIfAborted();
    const result = await importManagedResource({ ...options, overwrite: args.overwrite === true, validateSource,
      expectedTargetPath: preview.targetPath, validateSourceFile: path => assertReadableSource(caller, path) });
    return { preview: result.preview, transaction: result.transaction, status: "installed",
      verification: { entry: "not-tested", services: "not-tested" },
      note: "安装完成；不会自动启用或扩大权限。请实际打开入口并验证声明的服务，再报告运行结果。" };
  });
}

async function validateReadableSource(caller: Caller, path: string, kind: ResourceImportKind): Promise<void> {
  const root = kind === "skill" && lstatSync(path).isFile() ? dirname(path) : path;
  await enforceExecutionAsync(request(caller, "file-read", root));
  let count = 0;
  const queue = [root];
  while (queue.length) {
    caller.signal?.throwIfAborted();
    const file = queue.pop()!;
    if (++count > 100_000) throw new Error("安装来源超过 100000 个文件或目录，请先生成独立发布包");
    const relativePath = relative(root, file);
    if (relativePath.split(/[\\/]/).some(part => part.toLowerCase() === ".pi")) throw new Error(`安装来源包含不可读取的私有 .pi 路径：${file}`);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() && !stat.isDirectory()) throw new Error(`安装来源不能包含链接或特殊文件：${file}`);
    assertReadableSource(caller, file);
    if (stat.isDirectory()) queue.push(...readdirSync(file).map(name => join(file, name)));
    // Yield between batches so large dependency trees do not monopolize the host.
    if (count % 128 === 0) await new Promise<void>(done => setImmediate(done));
  }
}

function assertReadableSource(caller: Caller, path: string) {
  caller.signal?.throwIfAborted();
  if (previewExecution(request(caller, "file-read", path)).effect !== "allow") throw new Error(`安装来源包含不可读取的文件：${path}`);
}

function validateSourceHeaders(caller: Caller, path: string, kind: ResourceImportKind) {
  const root = kind === "skill" && lstatSync(path).isFile() ? dirname(path) : path;
  const candidates = lstatSync(root).isDirectory()
    ? [root, ...["app.json", "plugin.json", "openclaw.plugin.json", "package.json", "SKILL.md"].map(name => join(root, name)).filter(file => existsSync(file))]
    : [root];
  for (const file of candidates) {
    if (lstatSync(file).isSymbolicLink()) throw new Error("安装来源不能通过链接读取清单");
    assertReadableSource(caller, file);
  }
}

async function exportInstalled(caller: Caller, args: AgentResourceOperation) {
  if (!args.destination || !args.installedPath && !args.sourcePath) throw new Error("请提供资源路径和新的项目工作目录");
  const destination = serverFilePath(caller.projectDir, args.destination, true);
  if (!pathInside(caller.projectDir, destination) || canonicalPath(destination) === canonicalPath(caller.projectDir)
    || relative(caller.projectDir, destination).split(/[\\/]/).some(part => [".pi", ".git"].includes(part.toLowerCase()))) {
    throw new Error("请使用当前项目中独立的普通工作目录，不能写入 .pi 或 .git");
  }
  if (existsSync(destination)) throw new Error("工作目录已存在，请选择一个新目录，避免覆盖已有修改");
  if (args.sourcePath || args.contents || args.target) {
    if (!args.kind || !args.sourcePath || args.installedPath || args.contents && !["light", "bundled"].includes(args.contents))
      throw new Error("Use kind and sourcePath for a delivery, or installedPath alone for editable source.");
    const sourcePath = serverFilePath(caller.projectDir, args.sourcePath);
    await validateReadableSource(caller, sourcePath, args.kind);
    const preview = previewResourceImport({ projectDir: caller.projectDir, kind: args.kind, scope: "project", sourcePath });
    await enforceExecutionAsync(request(caller, "file-write", destination));
    const { exportDelivery } = await import("./resource-delivery.ts");
    return exportDelivery({ ...caller, preview, destination, contents: args.contents ?? "light", target: args.target,
      checkRead: path => assertReadableSource(caller, path),
      authorizeDownload: () => enforceExecutionAsync({ ...caller, source: "pi", capability: "network-access",
        operation: "resource.export.dependencies", summary: "Download missing locked dependency archives for offline delivery" }) });
  }
  if (!args.installedPath) throw new Error("请提供已安装资源路径");
  const installedPath = serverFilePath(caller.projectDir, args.installedPath);
  const installation = installations(caller.projectDir, args.kind).find(item => canonicalPath(item.path) === canonicalPath(installedPath));
  if (!installation) throw new Error("只能取出宿主已登记安装位置中的 App、插件、Skill 或主题");
  const rootStat = lstatSync(installation.path);
  if (rootStat.isDirectory() && installation.kind !== "skill") {
    const manifest = join(installation.path, `${installation.kind}.json`);
    if (!existsSync(manifest) || lstatSync(manifest).isSymbolicLink() || !lstatSync(manifest).isFile()) throw new Error("安装包缺少有效清单，不能作为源码取出");
  }
  await enforceExecutionAsync(request(caller, "file-read", `installed:${installation.kind}:${installation.path}`, true));
  await enforceExecutionAsync(request(caller, "file-write", destination));
  const files: { source: string; name: string }[] = [], omitted: string[] = [];
  let omittedCount = 0, totalBytes = 0;
  const omit = (name: string) => { omittedCount++; if (omitted.length < 20) omitted.push(name); };
  const queue = [{ path: installation.path, name: "" }];
  let scanned = 0;
  while (queue.length) {
    caller.signal?.throwIfAborted();
    const item = queue.pop()!, stat = lstatSync(item.path);
    if (++scanned > 100_000) throw new Error("安装包过大，请使用原始开发源码");
    if (stat.isSymbolicLink()) { omit(item.name); continue; }
    if (stat.isDirectory()) {
      for (const name of readdirSync(item.path)) {
        const path = join(item.path, name), child = item.name ? `${item.name}/${name}` : name;
        // Use a harmless filename to test the directory part of the shared code boundary.
        if (lstatSync(path).isDirectory() && !isPackageCodePath(`${child}/file.ts`)) { omit(child + "/"); continue; }
        queue.push({ path, name: child });
      }
    } else if (stat.isFile()) {
      const name = item.name || basename(item.path);
      if (!isPackageCodePath(name)) { omit(name); continue; }
      totalBytes += stat.size;
      if (totalBytes > 1024 * 1024 * 1024) throw new Error("可编辑包超过 1 GiB，请使用原始开发源码");
      files.push({ source: item.path, name });
    } else omit(item.name);
    if (scanned % 128 === 0) await new Promise<void>(done => setImmediate(done));
  }
  caller.signal?.throwIfAborted();
  mkdirSync(dirname(destination), { recursive: true });
  mkdirSync(destination); // Exclusive: a concurrent export never overwrites another draft.
  for (const file of files) {
    caller.signal?.throwIfAborted();
    if (lstatSync(file.source).isSymbolicLink() || !pathInside(installation.path, file.source)) throw new Error("安装包在复制期间已改变，请重新取出");
    const target = join(destination, file.name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file.source, target, constants.COPYFILE_EXCL);
  }
  return { kind: installation.kind, scope: installation.scope, installedPath: installation.path, destination,
    sourcePath: rootStat.isFile() ? join(destination, basename(installation.path)) : destination,
    files: files.length, bytes: totalBytes, omittedCount, omitted,
    note: "已复制可分发代码、说明和支持的资产；私有数据、隐藏文件、依赖及无法识别的文件未复制。请检查省略项、补齐构建依赖并验证成品，再 preview 和 install。安装包没有包含的原始源码无法恢复。" };
}
