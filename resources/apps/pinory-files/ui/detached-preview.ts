import type { ProjectFile } from "./types";

const textExtensions = new Set([
  ".bash", ".c", ".cmd", ".cpp", ".cs", ".css", ".env", ".go", ".h", ".hpp", ".htm", ".html",
  ".csv", ".java", ".js", ".json", ".jsonl", ".jsx", ".kt", ".less", ".log", ".md", ".mdx", ".mjs", ".ps1",
  ".py", ".pyi", ".rb", ".rs", ".scss", ".sh", ".sql", ".swift", ".toml", ".ts", ".tsx",
  ".txt", ".xml", ".yaml", ".yml",
]);
const textNames = /^(?:dockerfile.*|makefile|gnumakefile|\.env.*)$/i;
const mediaExtensions = /\.(?:gif|png|jpe?g|webp|svg|bmp|avif|ico|mp[34]|webm|wav|ogg|aac|flac|m4a|oga|opus|weba|m4v|mov|ogv)$/i;

/** Read-only formats get a separate renderer. Editing still opens Files itself. */
export function hasDetachedPreview(file:Pick<ProjectFile,"type"|"name"|"path">) {
  if(file.type!=="file"||/^pinory-(?:data|share):\/\//i.test(file.path))return false;
  const name=file.name.toLowerCase(),extension=name.slice(name.lastIndexOf("."));
  return mediaExtensions.test(name)||textExtensions.has(extension)||textNames.test(name)||/\.pdf$|\.docx$/i.test(name);
}
