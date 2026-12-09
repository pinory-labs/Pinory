import { ProjectStorageReports } from "./control-plane/project-storage-reports.ts";
import type { ControlDatabase } from "./control-plane/database.ts";
import { controlPlane } from "./control-plane/index.ts";
import { scanProjectStorage } from "./project-storage-scan.ts";
import { managedStorageId, managedStorageLocation, managedStorageRoot } from "./project-storage-location.ts";
import { agentDir, appHomeDir, runtimeHomeDir, resourcesDir, runtimeDir, buildDir } from "./paths.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import type { UiProject } from "./types.ts";
import { storageInstallations } from "./project-storage-packages.ts";
import { extensionDependencyStorage } from "./security/sandbox/filesystem-capabilities.ts";
import { currentRequestIdentity } from "./request-identity.ts";
import type { StorageClearPart, StoragePackageIdentity } from "../shared/project-storage-usage.ts";
import { packageDataSegment } from "./project-pi-layout.ts";
import { clearProjectPackageDirectory } from "./project-storage-clear.ts";
import { extensionDependencyPath, extensionDataStorageSource } from "./security/sandbox/extension-data-storage.ts";
import { reserveExtensionDependencyChanges, extensionDependencySlot } from "./extension-dependency-lifecycle.ts";
import { forgetDeletedWorkspaceThemeData } from "./control-plane/workspace-presentation.ts";
import { isProjectTaskActive, beginProjectTransition } from "./project-execution-gate.ts";

const reports = new WeakMap<ControlDatabase, ProjectStorageReports>();
function storageReports() {
  const { database } = controlPlane();
  let service = reports.get(database);
  if (!service) {
    const db = database.sql;
    service = new ProjectStorageReports(db, async subject => {
      const row = db.prepare("SELECT path FROM projects WHERE id=? AND path_key=?").get(subject.id, subject.pathKey);
      if (!row) throw new Error("Missing project");
      const workspace = String(row.path), managed = managedStorageId(workspace) === subject.id;
      const excluded = db.prepare("SELECT path FROM projects WHERE id<>?").all(subject.id).map(r => String(r.path));
      excluded.push(agentDir, managedStorageRoot, appHomeDir, runtimeHomeDir, runtimeDir, resourcesDir, database.botFiles.root);
      // Shared Bot files are attributed through their owner's records, never by walking the host store.
      const retainedBytes = managed ? 0 : Number(db.prepare(`SELECT coalesce(sum(b.retained_bytes + (
        SELECT coalesce(sum(g.bytes),0) FROM bot_runs r JOIN bot_run_file_groups g ON g.run_id=r.id WHERE r.bot_id=b.id
      )),0) AS counted FROM bots b WHERE b.project_id=?`).get(subject.id)!.counted);
      const isolatedStore = extensionDependencyStorage(workspace) === "private-linux-volume";
      return scanProjectStorage({ workspace, excluded, retainedBytes, installations: storageInstallations(workspace),
        volumeUsage: isolatedStore ? async () => {
          const { projectContainers } = await import("./security/sandbox/project-containers.ts");
          const { resolveContainerImage } = await import("./security/sandbox/docker.ts");
          return projectContainers.measureExtensionDependencies(workspace, resolveContainerImage({}));
        } : undefined,
        privateFiles: managed ? managedStorageLocation(managedStorageRoot, subject.id).privateFiles : undefined });
    });
    reports.set(database, service);
  }
  return service;
}
function canClear(project: UiProject) {
  const actor = currentRequestIdentity();
  if (!actor?.ownerSessionId) return false;
  const session = controlPlane().identity.authenticateSession(actor.ownerSessionId);
  return !!session && actor.userId === session.userId && actor.instanceId === session.instanceId &&
    (session.provider === "local-owner" || !!(session.projectIds?.includes(project.id) && session.ownedProjectIds?.includes(project.id)));
}
export async function projectStorageReport(project: UiProject, mode: "open" | "refresh" | "wait") {
  const report = await storageReports().read({ id: project.id, pathKey: pathKey(project.path) }, mode,
    managedStorageId(project.path) === project.id ? async () =>
      (await import("./platform/project-provisioner.ts")).managedProjectStorage.observedUsage(project.id) : undefined);
  return { ...report, canClear: canClear(project) };
}

export async function clearProjectStorage(project: UiProject, owner: StoragePackageIdentity, part: StorageClearPart) {
  const authorize = () => {
    const current = controlPlane().projects.find(project.id);
    if (!current || pathKey(current.path) !== pathKey(project.path) || !canClear(project)) throw Object.assign(new Error("只有本项目所有者可以清理项目存储"), { status: 403 });
  };
  authorize();
  if (!packageDataSegment(owner.kind, owner.id) || !["data", "dependencies"].includes(part) ||
    part === "dependencies" && owner.kind === "theme") throw new Error("无效的清理项目");
  const service = storageReports(), subject = { id: project.id, pathKey: pathKey(project.path) };
  const snapshot = (await service.read(subject, "wait")).breakdown;
  const row = snapshot?.packages.find(p => p.kind === owner.kind && p.id === owner.id);
  if (!row || !(part === "data" ? row.dataBytes : row.dependencyBytes)) throw new Error("没有可清理的已统计数据");
  let mayHaveChanged = false;
  const erase = async () => {
    authorize();
    const { database } = controlPlane();
    const protectedRoots = database.sql.prepare("SELECT path FROM projects WHERE id<>?").all(project.id).map(r => String(r.path))
      .filter(p => isSameOrInsideDirectory(project.path, p));
    protectedRoots.push(agentDir, runtimeHomeDir, runtimeDir, resourcesDir, buildDir, database.botFiles.root);
    if (!managedStorageId(project.path)) protectedRoots.push(managedStorageRoot);
    const remove = () => clearProjectPackageDirectory(project.path, owner, part, protectedRoots, authorize, () => {
      mayHaveChanged = true;
      if (owner.kind === "theme") forgetDeletedWorkspaceThemeData(project.path, owner.id);
    });
    if (part === "dependencies") {
      const volume = row.volumeBytes > 0;
      const release = reserveExtensionDependencyChanges([extensionDependencySlot(extensionDependencyPath(project.path, owner.id, owner.kind)),
        ...(volume ? [extensionDependencySlot(extensionDataStorageSource(owner.id, owner.kind), project.path)] : [])]);
      try {
        if (volume) {
          const { resolveContainerImage } = await import("./security/sandbox/docker.ts");
          const image = resolveContainerImage({});
          if (!image) throw new Error("未配置依赖卷所在的隔离环境");
          const { projectContainers } = await import("./security/sandbox/project-containers.ts");
          authorize();
          mayHaveChanged = true;
          if (await projectContainers.removeExtensionDependencies(project.path, owner.id, owner.kind, image) === "unavailable")
            throw new Error("无法连接隔离环境，已统计的隔离依赖仍未清理");
        }
        await remove();
      } finally { release(); }
    } else {
      await remove();
    }
  };
  try {
    if (owner.kind === "theme") await erase();
    else {
      if (isProjectTaskActive(project.path)) throw new Error("项目有任务正在执行，请在结束后清理");
      const gate = beginProjectTransition(project.path);
      try {
        await gate.ready;
        const kind = owner.kind;
        const item = kind !== "skill" && storageInstallations(project.path).reverse().find(p => p.kind === kind && p.id === owner.id);
        if (item) {
          const { withExtensionExecutionPolicyChange } = await import("./extension-module-host.ts");
          const { stopExtensionResourcesForMutation } = await import("./execution-lifecycle.ts");
          const { scheduleExtensionServices } = await import("./extension-service-supervisor.ts");
          try { await withExtensionExecutionPolicyChange(project.path, item.path,
            () => stopExtensionResourcesForMutation(project.path, "project", owner.id, item.path, kind, "storage-clear"), erase); }
          finally { scheduleExtensionServices(project, owner.id, kind); }
        } else await erase();
      } finally { gate.release(); }
    }
    mayHaveChanged = true; // A previously measured directory may already have been removed.
  } finally {
    if (mayHaveChanged) {
      service.invalidate(subject);
      if (managedStorageId(project.path) === project.id)
        (await import("./platform/project-provisioner.ts")).managedProjectStorage.forgetObservedUsage(project.id);
    }
  }
  controlPlane().database.audit("project.storage.clear."+part, project.id);
  return { cleared: true, isolatedDependenciesUnchecked: part === "dependencies" && !!snapshot?.volumeUnavailable };
}
