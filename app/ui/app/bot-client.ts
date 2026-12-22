import { currentInterfaceText } from "./interface-messages.ts";
import { botSourceModelRequired, type BotCard } from "../../shared/bots.ts";

export class BotApiError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

export function needsBotSourceModel(error: unknown): boolean {
  return error instanceof BotApiError && error.code === botSourceModelRequired;
}

export function botApiUrl(projectId: string, path = "", query?: Record<string, string>) {
  return `/api/bots${path}?${new URLSearchParams({ ...query, projectId })}`;
}

export async function botApi<T>(projectId: string, path = "", method = "GET", data?: unknown, signal?: AbortSignal, query?: Record<string, string>): Promise<T> {
  const response = await fetch(botApiUrl(projectId, path, query), {
    method, signal, ...(data === undefined ? {} : {
      ...(data instanceof FormData ? { body: data } : {
        body: JSON.stringify(data), headers: { "Content-Type": "application/json" },
      }),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new BotApiError(result.error ?? currentInterfaceText()("botConnectionFailed"), result.code);
  return result as T;
}
export const botTargetPath = (bot: BotCard) => bot.kind === "external"
  ? `/external/${encodeURIComponent(bot.product ?? bot.id)}` : `/${bot.id}`;
