import { shallowRef } from "vue";

// A UI refresh signal only. Authorization remains in the host's permission store.
export const permissionChanges=shallowRef({projectId:'',revision:0});
export function notifyPermissionChange(projectId:string){
  permissionChanges.value={projectId,revision:permissionChanges.value.revision+1};
}
