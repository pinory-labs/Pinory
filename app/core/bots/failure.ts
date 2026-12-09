import { botSourceModelRequired, botSourceProjectIssue } from "../../shared/bots.ts";
import type { ExecutionMode } from "../../shared/execution-mode.ts";
import type { ProjectAgent } from "../../shared/agents.ts";

export class BotServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function assertBotSourceProject(source: { executionMode?: ExecutionMode }) {
  const issue = botSourceProjectIssue(source.executionMode);
  if (issue) throw new BotServiceError(409, issue);
}

export class BotSourceModelError extends Error {
  readonly code = botSourceModelRequired;
  constructor(mode: ProjectAgent["model"]["mode"]) {
    super(mode === "inherit"
      ? "当前项目没有可用的默认聊天模型。请在「模型 → 默认用途与工具」检查项目默认聊天模型，也可以只给来源 Agent 单独选模型。"
      : "来源 Agent 单独指定的模型当前不可用。请在来源 Agent 的「模型」页检查设置。");
  }
}

export const botFailureMessages = {
  execution: "Bot 运行失败，请联系作者检查配置。",
  interrupted: "执行节点中断，本次任务未自动重放。",
  timeout: "Bot 运行超时。",
  access: "Bot 的来源项目或作者身份已不可用。",
  source_isolation: "Bot 的来源项目未启用隔离运行，请联系作者。",
  authorization: "运行期间 Bot 服务或使用授权已不可用。",
  source_permissions: "来源 Agent 的扩展权限或启用状态已变化，请联系作者检查并更新 Bot 配置。",
  budget: "本次请求超出任务额度或作者的模型预算。",
  allowance: "Bot 套餐剩余额度不足。可降低本次上限或补充额度。",
  window: "本时段的 Bot 额度不足。可降低本次上限，或等额度恢复后再发。",
  author_budget: "作者的模型余额或单次模型预算不足，请联系作者。",
  model: "Bot 模型未能完成回复，请联系作者检查模型服务。",
  context: "本次消息、附件或 Bot 设置超出了上下文预算。可以缩短消息、减少附件，或联系作者调整预算。",
  extension: "Bot 的扩展无法完成任务，请联系作者检查扩展和隔离环境。",
  runtime_limit: "这次任务需要的模型调用次数超过单次上限。可以把任务分成几步，在原会话继续。",
  attachment: "Bot 无法读取此附件。请检查图片大小和格式，或向作者确认支持的文件类型。",
  delivery: "Bot 无法保存本次结果，本次任务不扣 Bot 额度。",
  storage: "Bot 暂存空间已满，请稍后再试或联系作者。本次任务不扣 Bot 额度。",
} as const;
export type BotFailureCode = keyof typeof botFailureMessages;

export class BotRunFailure extends Error {
  readonly code: BotFailureCode;
  readonly diagnostic?: string;
  constructor(code: BotFailureCode, diagnostic?: string, cause?: unknown) {
    super(botFailureMessages[code], { cause });
    this.code = code;
    this.diagnostic = diagnostic;
  }
}
