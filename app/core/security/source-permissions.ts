import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { projectSecurityDir } from "../paths.ts";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import { permissionCategories, permissionSourceKey, permissionSourceOwner, type PermissionCategory, type PermissionSource, type SourcePermissionChoice } from "../../shared/permission-categories.ts";
import type { SecurityPolicy } from "./types.ts";

type Preferences = NonNullable<SecurityPolicy["sourcePermissions"]>;
const cache=new Map<string,{signature:string;value:Preferences}>();
function fileFor(projectDir:string) {
  return join(projectSecurityDir(projectDir), "source-permissions.json");
}
export function readSourcePermissions(projectDir:string): Preferences {
  const file=fileFor(projectDir),stat=existsSync(file)?statSync(file):undefined;
  const signature=stat?`${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`:"missing";
  if(cache.get(file)?.signature===signature)return cache.get(file)!.value;
  const value=(readJsonFile(file)??{}) as Preferences;
  if(!value||Array.isArray(value)||typeof value!=="object")throw new Error("来源权限设置无效");
  const categories=new Set(Object.values(permissionCategories));
  for(const [key,choices] of Object.entries(value)) {
    if(!/^(?:runtime|app|plugin):[\w.-]{1,180}$/.test(key)||!choices||Array.isArray(choices)||typeof choices!=="object")throw new Error("来源权限设置无效");
    for(const [category,choice] of Object.entries(choices))if(!categories.has(category as PermissionCategory)||!["allow","ask","deny"].includes(choice!))throw new Error("来源权限设置无效");
  }
  cache.set(file,{signature,value});while(cache.size>64)cache.delete(cache.keys().next().value!);
  return value;
}
export function writeSourcePermission(projectDir:string,source:PermissionSource,category:PermissionCategory,choice:SourcePermissionChoice) {
  writeSourcePermissions(projectDir,source,{[category]:choice});
}
export function writeSourcePermissions(projectDir:string,source:PermissionSource,changes:Partial<Record<PermissionCategory,SourcePermissionChoice>>) {
  if(!source||!["agent","app","plugin"].includes(source.kind)||!/^[\w.-]{1,180}$/.test(source.id)||source.kind==="agent"&&source.id!=="project-agent")throw new Error("权限来源无效");
  const entries=Object.entries(changes) as [PermissionCategory,SourcePermissionChoice][];
  if(source.kind==='agent'&&entries.some(([category])=>category==='project-config'))throw new Error("项目配置权限仅适用于 App 和插件");
  for(const [category,choice] of entries)if(!Object.values(permissionCategories).includes(category)||!["default","allow","ask","deny"].includes(choice))throw new Error("权限选项无效");
  const data=structuredClone(readSourcePermissions(projectDir)),key=permissionSourceKey(permissionSourceOwner(source));
  for(const [category,choice] of entries){
    if(choice==="default") {if(data[key]){delete data[key][category];if(!Object.keys(data[key]).length)delete data[key];}}
    else {(data[key]??={})[category]=choice;}
  }
  if(Object.keys(data).length>1024)throw new Error("来源权限数量已满");
  writeJsonAtomic(fileFor(projectDir),data);cache.delete(fileFor(projectDir));
}
