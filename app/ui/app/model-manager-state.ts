export function mergeFetchedModelDrafts<T extends { id: string }>(
  currentModels: T[],
  fetchedModelIds: string[],
  selectedFetchedModelIds: Record<string, boolean>,
  createModel: (modelId: string) => T
): T[] {
  const selectedModelIds = fetchedModelIds.filter((modelId) => selectedFetchedModelIds[modelId]);
  const currentModelsById = new Map(currentModels.map((model) => [model.id.trim(), model]));
  return [
    ...currentModels,
    ...selectedModelIds.filter((modelId) => !currentModelsById.has(modelId)).map(createModel)
  ];
}

export function nextProviderId(base: string, existingIds: string[]): string {
  const normalized = base.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "custom";
  if (!existingIds.includes(normalized)) return normalized;
  let index = 2;
  while (existingIds.includes(normalized + "-" + index)) index++;
  return normalized + "-" + index;
}

export function modelConfigFingerprint(value: unknown): string {
  return JSON.stringify(value);
}
