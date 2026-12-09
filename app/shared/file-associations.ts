import type { AppDefinition } from "./apps.ts";
export type FileAssociations = Record<string, string>;
export type OpenableFile = { name: string; mimeType: string; type: "file" | "folder" };
export function fileAssociationType(file: OpenableFile, declaredTypes: Iterable<string> = []) {
  if (file.type === "folder") return "inode/directory";
  const name = file.name.toLowerCase(), dot = name.lastIndexOf(".");
  let extension = dot > 0 ? name.slice(dot) : "";
  for (const type of declaredTypes) {
    if (type.startsWith(".") && name.endsWith(type) && type.length > extension.length && type.length < name.length) extension = type;
  }
  return extension || "name:" + name;
}
/** Capability declarations describe formats, never filesystem authority. */
export function appOpensFile(app: Pick<AppDefinition, "fileOpenMode" | "fileTypes">, file: OpenableFile) {
  if (app.fileOpenMode !== "reference") return false;
  const key = fileAssociationType(file), name = file.name.toLowerCase();
  return (app.fileTypes ?? []).some(type => type === key || type.startsWith(".") && file.name.toLowerCase().endsWith(type) || type === file.mimeType || type.endsWith("/*") && file.type !== "folder" && file.mimeType.startsWith(type.slice(0, -1))
    || type.startsWith("name:") && (type.endsWith("*") ? name.startsWith(type.slice(5, -1)) : name === type.slice(5)));
}
export function validFileType(value: string) {
  return /^(?:\.[a-z0-9][a-z0-9._+-]*|name:[^\x00-\x20/\\:*?]+\*?|[a-z0-9.+-]+\/(?:[a-z0-9.+-]+|\*))$/.test(value) && value.length <= 150;
}
export const fileAssociationsFileName = "file-associations.json";
export function appPreviewsFile(app: Pick<AppDefinition, "fileOpenMode" | "fileTypes" | "preview">, file: OpenableFile) {
  return !!app.preview && file.type === "file" && appOpensFile(app, file) &&
    appOpensFile({ ...app, fileTypes: app.preview.fileTypes ?? app.fileTypes }, file);
}
