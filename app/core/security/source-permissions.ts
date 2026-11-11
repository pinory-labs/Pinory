import { controlPlane } from "../control-plane/index.ts";
import { pathKey } from "../path-utils.ts";
import { permissionCategories, permissionSourceKey, permissionSourceOwner, type PermissionCategory, type PermissionSource, type SourcePermissionChoice } from "../../shared/permission-categories.ts";
import type { SecurityPolicy } from "./types.ts";

type Preferences = NonNullable<SecurityPolicy["sourcePermissions"]>;
// Unregistered execution fixtures have no durable project authority.
const transient = new Map<string, Preferences>();
export function readSourcePermissions(projectDir: string): Preferences {
  const { projects, policies } = controlPlane();
  const project = projects.findByPath(projectDir);
  return project ? policies.read(project.id) : structuredClone(transient.get(pathKey(projectDir)) ?? {});
}
export function validateSourcePermissions(value: unknown): asserts value is Preferences {
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("来源权限设置无效");
  const categories = new Set(Object.values(permissionCategories));
  for (const [key, choices] of Object.entries(value)) {
    if (!/^(?:runtime|app|plugin):[\w.-]{1,180}$/.test(key) || !choices || Array.isArray(choices) || typeof choices !== "object") {
      throw new Error("来源权限设置无效");
    }
    for (const [category, choice] of Object.entries(choices)) {
      if (!categories.has(category as PermissionCategory) || typeof choice !== "string" || !["allow", "ask", "deny"].includes(choice)) {
        throw new Error("来源权限设置无效");
      }
    }
  }
}
export function writeSourcePermission(projectDir: string, source: PermissionSource, category: PermissionCategory, choice: SourcePermissionChoice): void {
  writeSourcePermissions(projectDir, source, { [category]: choice });
}
export function writeSourcePermissions(
  projectDir: string, source: PermissionSource, changes: Partial<Record<PermissionCategory, SourcePermissionChoice>>
): void {
  if (!source || !["agent", "app", "plugin"].includes(source.kind) || !/^[\w.-]{1,180}$/.test(source.id)
    || source.kind === "agent" && source.id !== "project-agent") throw new Error("权限来源无效");
  const entries = Object.entries(changes) as [PermissionCategory, SourcePermissionChoice][];
  if (source.kind === "agent" && entries.some(([category]) => category === "project-config")) throw new Error("项目配置权限仅适用于 App 和插件");
  for (const [category, choice] of entries) {
    if (!Object.values(permissionCategories).includes(category) || !["default", "allow", "ask", "deny"].includes(choice)) throw new Error("权限选项无效");
  }
  const { database, projects, policies } = controlPlane();
  database.transaction(() => {
    const project = projects.findByPath(projectDir);
    const data = project ? policies.read(project.id) : structuredClone(transient.get(pathKey(projectDir)) ?? {});
    const key = permissionSourceKey(permissionSourceOwner(source));
    for (const [category, choice] of entries) {
      if (choice === "default") {
        if (data[key]) {
          delete data[key][category];
          if (!Object.keys(data[key]).length) delete data[key];
        }
      } else (data[key] ??= {})[category] = choice;
    }
    if (Object.keys(data).length > 1024) throw new Error("来源权限数量已满");
    validateSourcePermissions(data);
    if (project) policies.replace(project.id, data);
    else transient.set(pathKey(projectDir), data);
  });
}
