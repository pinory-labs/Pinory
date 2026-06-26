import { readdir, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { includedExtensions } from "./config.ts";
import type { KnowledgeConfig, SourceFile } from "./types.ts";

const skippedDirectoryNames = new Set([
  ".git",
  ".hg",
  ".svn",
  ".pi",
  ".cache",
  ".next",
  ".nuxt",
  "node_modules",
  "runtime",
  "dist",
  "build",
  "out",
  "coverage",
  "userdata"
]);

export async function scanSourceFiles(sourceDir: string, config: KnowledgeConfig): Promise<SourceFile[]> {
  const extensions = includedExtensions(config);
  const files: SourceFile[] = [];
  await walkDirectory(sourceDir, sourceDir, extensions, config.maxFileBytes, files);
  return files.sort((left, right) => left.relativePath.localeCompare(right.relativePath, "zh-Hans-CN"));
}

async function walkDirectory(
  rootDir: string,
  currentDir: string,
  extensions: Set<string>,
  maxFileBytes: number,
  files: SourceFile[]
): Promise<void> {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (shouldSkipDirectory(entry.name)) continue;
      await walkDirectory(rootDir, fullPath, extensions, maxFileBytes, files);
      continue;
    }
    if (!entry.isFile()) continue;
    const extension = extname(entry.name).toLowerCase();
    if (!extensions.has(extension)) continue;
    let fileStat;
    try {
      fileStat = await stat(fullPath);
    } catch {
      continue;
    }
    if (fileStat.size <= 0 || fileStat.size > maxFileBytes) continue;
    files.push({
      path: fullPath,
      relativePath: slashPath(relative(rootDir, fullPath)),
      extension,
      size: fileStat.size,
      mtimeMs: fileStat.mtimeMs
    });
  }
}

function shouldSkipDirectory(name: string): boolean {
  if (skippedDirectoryNames.has(name)) return true;
  return name.length > 1 && name.startsWith(".") && name !== ".well-known";
}

export function slashPath(value: string): string {
  return value.replace(/\\/g, "/");
}
