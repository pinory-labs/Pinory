import { permissionCategory, permissionCategoryLabel } from "../../shared/permission-categories.ts";
import type { Grant } from "./security-approvals";
import { permissionSetting } from "../../shared/permission-settings.ts";

export function groupPermissionGrants(grants: Grant[]) {
  const owners = new Map<string, { key: string; kind: string; id: string; label: string; permissions: Array<{ key: string; label: string; grants: Grant[] }> }>();
  for (const grant of grants) {
    const owner = grant.owner ?? { kind: "principal", id: grant.principalId ?? "*", label: grant.principalId === "*" ? "策略授权（全部主体）" : grant.principalId ?? "策略授权" };
    const key = `${owner.kind}:${owner.id}`;
    let group = owners.get(key);
    if (!group) {
      group = { key, kind: owner.kind, id: owner.id, label: owner.label ?? owner.id, permissions: [] };
      owners.set(key, group);
    }
    const category = grant.category ?? permissionCategory(grant.capability) ?? grant.capability;
    const setting = permissionSetting(category);
    const permissionKey = `${grant.effect ?? "allow"}:${setting?.id ?? category}`;
    let permission = group.permissions.find(item => item.key === permissionKey);
    if (!permission) {
      permission = { key: permissionKey, label: (grant.effect === "deny" ? "禁止 · " : "") + (setting && setting.categories.length > 1 ? setting.label : permissionCategoryLabel(category)), grants: [] };
      group.permissions.push(permission);
    }
    permission.grants.push(grant);
  }
  return [...owners.values()].sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
}
