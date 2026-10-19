import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostStateDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";

type Owner = { projectDir: string; extensionId: string; extensionKind: "app" | "plugin" };
export type AppSessionBinding = { file: string; sessionId: string; initialized: boolean };
/** The business key is scoped by project and package, never by the selected host chat or view. */
export function reserveAppAgentSession(owner: Owner, key: string): AppSessionBinding {
  const identity = JSON.stringify([pathKey(owner.projectDir), owner.extensionKind, owner.extensionId, key]);
  const dir = join(hostStateDir, "app-agent-sessions");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${createHash("sha256").update(identity).digest("hex")}.json`);
  const binding = { identity, sessionId: randomUUID(), initialized: false };
  try { writeFileSync(file, JSON.stringify(binding), { flag: "wx" }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const saved = JSON.parse(readFileSync(file, "utf8"));
  if (saved.identity !== identity || typeof saved.sessionId !== "string" || typeof saved.initialized !== "boolean") throw new Error("应用对话记录损坏");
  return { file, sessionId: saved.sessionId, initialized: saved.initialized };
}
export function markAppAgentSessionInitialized(binding: AppSessionBinding): void {
  if (!existsSync(binding.file)) throw new Error("应用对话记录丢失");
  const saved = JSON.parse(readFileSync(binding.file, "utf8"));
  if (saved.initialized) return;
  const temporary = `${binding.file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify({ ...saved, initialized: true }));
  renameSync(temporary, binding.file);
}
export function appAgentSessionInitialized(binding: AppSessionBinding): boolean {
  const saved = JSON.parse(readFileSync(binding.file, "utf8"));
  if (saved.sessionId !== binding.sessionId || typeof saved.initialized !== "boolean") throw new Error("应用对话记录已改变");
  return saved.initialized;
}
