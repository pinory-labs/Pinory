import { requireExtensionDataDirectory } from "../../../extension-runtime/extension-data.ts";
import { getExtensionDataDirectories } from "../../../extension-runtime/extension-context.ts";
import { join } from "node:path";

export const pluginId = "pi-knowledge";
export const contextMessageType = "pi-knowledge-context";

export function projectKnowledgeDataDir(projectDir: string): string {
  return requireExtensionDataDirectory(getExtensionDataDirectories(pluginId, projectDir), "project");
}

export function projectKnowledgeIndexDir(projectDir: string): string {
  return join(projectKnowledgeDataDir(projectDir), "index");
}

export function documentsFile(projectDir: string): string {
  return join(projectKnowledgeIndexDir(projectDir), "documents.jsonl");
}

export function chunksFile(projectDir: string): string {
  return join(projectKnowledgeIndexDir(projectDir), "chunks.jsonl");
}

export function vectorsFile(projectDir: string): string {
  return join(projectKnowledgeIndexDir(projectDir), "vectors.jsonl");
}

export function keywordIndexFile(projectDir: string): string {
  return join(projectKnowledgeIndexDir(projectDir), "keyword.json");
}

export function manifestFile(projectDir: string): string {
  return join(projectKnowledgeIndexDir(projectDir), "manifest.json");
}

export function runsFile(projectDir: string): string {
  return join(projectKnowledgeDataDir(projectDir), "runs.jsonl");
}
