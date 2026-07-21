import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const instructionsRelativePath = path.join(".pi", "data", "harness", "agents.md");

export default function harnessCreator(pi: ExtensionAPI): void {
  pi.on("before_agent_start", async (event, ctx) => {
    const instructionsPath = path.join(ctx.cwd, instructionsRelativePath);
    let instructions: string;
    try {
      instructions = (await readFile(instructionsPath, "utf8")).trim();
    } catch (error: unknown) {
      if (isMissingFile(error)) return;
      console.warn(`[harness-creator] Failed to read ${instructionsPath}: ${errorMessage(error)}`);
      return;
    }

    if (!instructions) return;
    return {
      systemPrompt: `${event.systemPrompt}\n\n## Project Harness\n\n${instructions}\n`
    };
  });

  pi.registerCommand("harness-status", {
    description: "显示当前项目 Harness 的加载状态",
    handler: async (_args, ctx) => {
      const instructionsPath = path.join(ctx.cwd, instructionsRelativePath);
      try {
        const instructions = (await readFile(instructionsPath, "utf8")).trim();
        ctx.ui.notify(
          instructions
            ? `Harness 已启用：${instructionsPath}`
            : `Harness 指令为空：${instructionsPath}`,
          instructions ? "info" : "warning"
        );
      } catch (error: unknown) {
        ctx.ui.notify(
          isMissingFile(error)
            ? `Harness 尚未初始化：${instructionsPath}`
            : `Harness 状态读取失败：${errorMessage(error)}`,
          isMissingFile(error) ? "info" : "error"
        );
      }
    }
  });
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
