import { permissionCategory } from "../../shared/permission-categories.ts";
import { resourceUninstallCapability } from "../../shared/extension-uninstall.ts";
import type { Grant } from "./security-approvals";
import { permissionSetting } from "../../shared/permission-settings.ts";
import { interfaceText, defaultInterfaceLanguage, type InterfaceLanguage } from "./interface-catalogs.ts";

export function groupPermissionGrants(grants: Grant[], locale: InterfaceLanguage = defaultInterfaceLanguage) {
  const text = interfaceText(locale);
  const owners = new Map<string, { key: string; kind: string; id: string; label: string; permissions: Array<{
    key: string; category: string; grants: [Grant, ...Grant[]];
  }> }>();
  for (const grant of grants) {
    const owner = grant.owner ?? { kind: "principal", id: grant.principalId ?? "*", label: grant.principalId === "*" ? text("policyGrantAll") : grant.principalId ?? text("policyGrant") };
    const key = `${owner.kind}:${owner.id}`;
    let group = owners.get(key);
    if (!group) {
      group = { key, kind: owner.kind, id: owner.id, label: owner.label ?? owner.id, permissions: [] };
      owners.set(key, group);
    }
    const category = grant.category ?? permissionCategory(grant.capability) ?? grant.capability;
    const setting = permissionSetting(category);
    const action = grant.credentialAction?.definition;
    const operation = grant.capability === resourceUninstallCapability ? `:${grant.operation ?? ""}` : "";
    const permissionKey = action ? `credential-action:${grant.id}` : `${grant.effect ?? "allow"}:${setting?.id ?? category}${operation}`;
    const permission = group.permissions.find(item => item.key === permissionKey);
    if (permission) permission.grants.push(grant);
    else group.permissions.push({ key: permissionKey, category: setting?.id ?? category, grants: [grant] });
  }
  return [...owners.values()].sort((a, b) => a.label.localeCompare(b.label, locale));
}
