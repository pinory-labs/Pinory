import type { ProjectAgent } from "../../shared/agents.ts";
import type { BotCard } from "../../shared/bots.ts";
import { currentInterfaceText } from "./interface-messages.ts";

export type AgentPickerEntry =
  | { key: string; name: string; description: string; agent: ProjectAgent; bot?: undefined }
  | { key: string; name: string; description: string; bot: BotCard; agent?: undefined };

export const botPickerKey = (bot: Pick<BotCard, "kind" | "id">) => `bot:${bot.kind}:${bot.id}`;
export const agentPickerKey = (id: string) => `agent:${id}`;

export function agentPickerEntries(agents: readonly ProjectAgent[], own: readonly BotCard[], external: readonly BotCard[]): AgentPickerEntry[] {
  const sources = new Map(agents.map(agent => [agent.id, agent]));
  const fallback = currentInterfaceText()("generalAssistant");
  return [
    ...agents.map(agent => ({ key: agentPickerKey(agent.id), name: agent.name, description: agent.description || fallback, agent })),
    ...[...own.filter(bot => bot.shortcut && sources.has(bot.agentId ?? "")), ...external.filter(bot => bot.shortcut)].map(bot => ({
      key: botPickerKey(bot), name: bot.name,
      description: bot.description || fallback, bot,
    })),
  ];
}

export const botBadgeLabel = (bot: BotCard) => currentInterfaceText()(bot.kind === "external" ? "externalBot" : "ownBot");
