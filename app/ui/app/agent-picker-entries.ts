import type { ProjectAgent } from "../../shared/agents.ts";
import type { BotCard } from "../../shared/bots.ts";

export type AgentPickerEntry =
  | { key: string; name: string; description: string; agent: ProjectAgent; bot?: undefined }
  | { key: string; name: string; description: string; bot: BotCard; agent?: undefined };

export const botPickerKey = (bot: Pick<BotCard, "kind" | "id">) => `bot:${bot.kind}:${bot.id}`;
export const agentPickerKey = (id: string) => `agent:${id}`;

export function agentPickerEntries(agents: readonly ProjectAgent[], own: readonly BotCard[], external: readonly BotCard[]): AgentPickerEntry[] {
  const sources = new Map(agents.map(agent => [agent.id, agent]));
  return [
    ...agents.map(agent => ({ key: agentPickerKey(agent.id), name: agent.name, description: agent.description || "通用助手", agent })),
    ...[...own.filter(bot => bot.shortcut && sources.has(bot.agentId ?? "")), ...external.filter(bot => bot.shortcut)].map(bot => ({
      key: botPickerKey(bot), name: bot.name,
      description: bot.description || "通用助手", bot,
    })),
  ];
}

export const botBadgeLabel = (bot: BotCard) => bot.kind === "external" ? "外部 Bot" : "自用 Bot";
