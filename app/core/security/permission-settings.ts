import { permissionCategory, permissionSourceKey, permissionSourceOwner, type PermissionCategory, type PermissionSource, type SourcePermissionChoice } from "../../shared/permission-categories.ts";
import { ApprovalDecisionError } from "./approval.ts";
import { getSecurityRuntime } from "./runtime.ts";
import { readSourcePermissions, writeSourcePermissions } from "./source-permissions.ts";
import { extensionPermission, type PermissionSetting } from "../../shared/permission-settings.ts";

/** Host UI only. No settings writer is exported to extension Host APIs. */
export function setSourcePermission(projectDir:string,source:PermissionSource,category:PermissionCategory,choice:SourcePermissionChoice) {
  setSourcePermissions(projectDir,source,{[category]:choice});
}
function setSourcePermissions(projectDir:string,source:PermissionSource,changes:Partial<Record<PermissionCategory,SourcePermissionChoice>>) {
  const runtime=getSecurityRuntime(projectDir),key=permissionSourceKey(permissionSourceOwner(source));
  writeSourcePermissions(projectDir,source,changes);
  runtime.broker.setPolicy({...runtime.broker.getPolicy(),sourcePermissions:readSourcePermissions(projectDir)});
  for(const grant of runtime.broker.listGrants()) {
    if(grant.revokedAt||!grant.owner||permissionSourceKey(grant.owner)!==key)continue;
    const category=grant.category??permissionCategory(grant.capability);
    if(category&&changes[category])runtime.broker.revokeGrant(grant.id,"用户更新此来源的操作权限");
  }
  runtime.approvals.recheck(runtime.broker.getPolicy().approvalMode!=="off");
}

export function setPermissionSetting(projectDir:string,source:PermissionSource,setting:PermissionSetting,allowed:boolean) {
  setSourcePermissions(projectDir,source,Object.fromEntries(setting.categories.map(category=>[category,allowed?'allow':'deny'])));
}

/** Both first-use decisions and settings switches update the same host-owned preferences. */
export function decideExtensionPermission(projectDir:string,id:string,allowed:boolean) {
  const runtime=getSecurityRuntime(projectDir);
  const pending=[...runtime.approvals.list(),...runtime.approvals.deferred()].find(row=>row.id===id);
  if(!pending)throw new ApprovalDecisionError('审批请求不存在或已过期');
  if("onceOnly" in pending && pending.onceOnly)throw new ApprovalDecisionError("此操作只能确认本次");
  runtime.approvals.assertCurrent(id);
  const permission=extensionPermission(pending.request);
  if(!permission)throw new ApprovalDecisionError('此请求不支持应用权限开关');
  if (pending.request.capability === "secret.use") {
    if (allowed) runtime.approvals.approve(id, "project");
    else runtime.approvals.deny(id);
    return;
  }
  setPermissionSetting(projectDir,permission.source,permission.setting,allowed);
}
