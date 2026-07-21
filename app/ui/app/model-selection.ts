export type ComposerModelSelection = {
  activeModelId: string;
  sendModelId: string;
};

export type PromptModelSelection = {
  id: string;
  label: string;
  provider: string;
  modelId: string;
  input: string[];
};

export function reconcileRuntimeModelSelection(
  current: ComposerModelSelection,
  runtimeModelId: string,
  preserveSendModel: boolean
): ComposerModelSelection {
  return {
    activeModelId: runtimeModelId,
    sendModelId: preserveSendModel && current.sendModelId ? current.sendModelId : runtimeModelId
  };
}

export function snapshotPromptModelSelection(model: PromptModelSelection): PromptModelSelection {
  return {
    id: model.id,
    label: model.label,
    provider: model.provider,
    modelId: model.modelId,
    input: [...model.input]
  };
}

export function attachPromptModelSelection<T extends Record<string, unknown>>(
  command: T,
  model: PromptModelSelection
): T & { promptProvider: string; promptModelId: string } {
  return {
    ...command,
    promptProvider: model.provider,
    promptModelId: model.modelId
  };
}
