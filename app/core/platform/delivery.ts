import { z } from "zod";
import type { ManagedAccess } from "../../shared/identity.ts";

const deadline=z.iso.datetime({offset:true}).nullable().transform(value=>value===null?undefined:Date.parse(value));
const grant=z.object({key:z.string().min(1),projectId:z.string().min(1),source:z.string().min(1),
  label:z.string().min(1),agent:z.boolean(),position:z.number().int().nonnegative(),until:deadline});
const envelope=z.object({
  origin:z.url(),validUntil:deadline,brandId:z.uuid().nullable(),brandRevision:z.uuid().nullable(),
  projects:z.array(z.object({id:z.string().min(1),role:z.enum(["owner","member"])})).max(2000),
}).and(z.discriminatedUnion("mode",[
  z.object({mode:z.literal("workspace"),revision:z.null(),apps:z.tuple([])}),
  z.object({mode:z.literal("apps"),revision:z.uuid(),apps:z.array(grant).max(100)}),
]));
export function assignedAccess(input:unknown,origin:string,exists:(id:string)=>boolean) {
  const data=envelope.parse(input);
  if(new URL(data.origin).origin!==origin)throw new Error("主机地址与授权不符");
  const {validUntil}=data;
  if(validUntil!==undefined && validUntil<=Date.now())throw new Error("账号已到期");
  const assignments=data.projects.filter(p=>exists(p.id));
  const assigned=new Set(assignments.map(p=>p.id));
  const access:ManagedAccess={
    validUntil,brandId:data.brandId??undefined,brandRevision:data.brandRevision??undefined,
    ...(data.mode==="apps" && {delivery:{revision:data.revision,apps:data.apps.filter(item=>assigned.has(item.projectId))}}),
  };
  return {assignments,access};
}
