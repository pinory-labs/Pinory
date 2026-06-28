import { AsyncLocalStorage } from "node:async_hooks";

export type ChannelTurnContext = {
  systemPrompt?: string;
};

const channelTurnContextStorage = new AsyncLocalStorage<ChannelTurnContext>();

export function getChannelTurnContext(): ChannelTurnContext | undefined {
  return channelTurnContextStorage.getStore();
}

export function runWithChannelTurnContext<T>(context: ChannelTurnContext, action: () => Promise<T>): Promise<T> {
  return channelTurnContextStorage.run(context, action);
}
