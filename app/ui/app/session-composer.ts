import type { ThinkingLevelId } from "./types.ts";

export type SessionComposerModel = {
  provider?: string;
  id?: string;
  modelId?: string;
};

export type SessionComposerContext = {
  model?: SessionComposerModel | null;
  thinkingLevel?: unknown;
};

export type SessionComposerModelOption = {
  id: string;
  provider: string;
  modelId: string;
};

export type ResolvedSessionComposerContext = {
  modelId?: string;
  thinkingLevel: ThinkingLevelId | "auto";
};

const thinkingLevelIds = new Set<ThinkingLevelId>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

export function resolveSessionComposerContext(
  models: readonly SessionComposerModelOption[],
  context: SessionComposerContext | undefined
): ResolvedSessionComposerContext {
  const modelContext = context?.model;
  const provider = typeof modelContext?.provider === "string" ? modelContext.provider : "";
  const modelId = typeof modelContext?.id === "string"
    ? modelContext.id
    : typeof modelContext?.modelId === "string"
      ? modelContext.modelId
      : "";
  const model = models.find((item) => item.provider === provider && item.modelId === modelId);
  const thinkingLevel = typeof context?.thinkingLevel === "string" && thinkingLevelIds.has(context.thinkingLevel as ThinkingLevelId)
    ? context.thinkingLevel as ThinkingLevelId
    : "auto";
  return {
    ...(model ? { modelId: model.id } : {}),
    thinkingLevel
  };
}
