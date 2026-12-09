/** A secondary inference call bound to the Bot's already selected model. */
export type BotInferenceRequest = {
  prompt: string;
  systemPrompt?: string;
  maxTokens?: number;
};

export type BotInferenceResult = {
  text: string;
  model: { provider: string; id: string };
  usage: unknown;
};

export type BotInference = (request: BotInferenceRequest, signal?: AbortSignal) => Promise<BotInferenceResult>;
