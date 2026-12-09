import { createProjectPrincipal } from "../../security/project-principal.ts";
import { getSecurityRuntime } from "../../security/runtime.ts";
import { currentSecurityContext } from "../../security/context.ts";
import type { TaskFile } from "../../bots/task-files.ts";

export async function confirmExternalBotRequest(input: { project: string; session: string; name: string; text: string;
  files: readonly TaskFile[]; maximum: number; free: boolean; kind: "own" | "external"; signal?: AbortSignal }) {
  const { project, session, name, text, files, maximum, free, kind, signal } = input;
  const execution = currentSecurityContext();
  const attachmentList = files.length ? `\n\n附件：${files.map(f => `${f.name}（${f.content.length.toLocaleString()} 字节）`).join("、")}` : "";
  const billing = kind === "own" ? "本次使用自用 Bot 配置的模型。" : free ? "本次使用免费邀请。" : `本次最多消耗 ${maximum} Bot 额度。`;
  const summary = `${billing}\n\n${text}${attachmentList}`;
  const queue = getSecurityRuntime(project).approvals;
  const result = await queue.confirmOnce({
    capability: "net.connect", operation: kind === "own" ? "bot.dispatch-own" : "bot.dispatch", resource: { kind: "generic", value: name },
    principal: createProjectPrincipal(project, { sessionId: session, ...(execution?.chain ? { chain: [...execution.chain] } : {}) }),
    constraints: execution?.constraints, interactive: true, approvalRequired: true,
    reason: `将本次文本和所选附件发给${kind === "own" ? "自用" : "外部"} Bot。`, summary,
  }, 60_000, signal);
  if (result.effect !== "allow") throw new Error("用户没有批准发送");
}
