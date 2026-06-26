import { loadConfig } from "../lib/config.ts";
import { ensureKnowledgeDirectories, readKnowledgeStatus, runKnowledgeIndex } from "../lib/indexer.ts";
import type { KnowledgeStatus } from "../lib/types.ts";

type PanelRequest = {
  method?: string;
  projectDir?: string;
  agentDir?: string;
};

type PanelResult = {
  status: "idle" | "success" | "error";
  message: string;
  knowledge?: KnowledgeStatus & {
    changedFiles?: number;
    removedFiles?: number;
    skippedFiles?: number;
  };
  host?: {
    needsReload?: boolean;
  };
};

const request = await readRequest();
const result = await handleRequest(request);
process.stdout.write(JSON.stringify(result));

async function handleRequest(request: PanelRequest): Promise<PanelResult> {
  const projectDir = readRequiredString(request.projectDir, "projectDir");
  const agentDir = readRequiredString(request.agentDir, "agentDir");
  if (request.method === "status" || request.method === undefined) {
    const config = loadConfig(projectDir, agentDir);
    await ensureKnowledgeDirectories(config);
    return {
      status: "success",
      message: "知识库状态已刷新",
      knowledge: await readKnowledgeStatus(config)
    };
  }
  if (request.method === "index") {
    const config = loadConfig(projectDir, agentDir);
    const result = await runKnowledgeIndex(config);
    return {
      status: "success",
      message: "知识库索引已更新",
      knowledge: result
    };
  }
  if (request.method === "rebuild") {
    const config = loadConfig(projectDir, agentDir);
    const result = await runKnowledgeIndex(config, { force: true });
    return {
      status: "success",
      message: "知识库索引已重建",
      knowledge: result
    };
  }
  return { status: "error", message: `未知方法：${request.method ?? ""}` };
}

async function readRequest(): Promise<PanelRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) as PanelRequest : {};
}

function readRequiredString(value: unknown, label: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new Error(`${label} 不能为空`);
}
