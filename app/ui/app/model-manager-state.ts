export function mergeFetchedModelDrafts<T extends { id: string }>(
  currentModels: T[],
  fetchedModelIds: string[],
  selectedFetchedModelIds: Record<string, boolean>,
  createModel: (modelId: string) => T
): T[] {
  const fetchedModelIdSet = new Set(fetchedModelIds);
  const selectedModelIds = fetchedModelIds.filter((modelId) => selectedFetchedModelIds[modelId]);
  const selectedModelIdSet = new Set(selectedModelIds);
  const currentModelsById = new Map(currentModels.map((model) => [model.id.trim(), model]));
  return [
    ...currentModels.filter((model) => !fetchedModelIdSet.has(model.id.trim()) || selectedModelIdSet.has(model.id.trim())),
    ...selectedModelIds.filter((modelId) => !currentModelsById.has(modelId)).map(createModel)
  ];
}

export function modelConfigFingerprint(value: unknown): string {
  return JSON.stringify(value);
}
