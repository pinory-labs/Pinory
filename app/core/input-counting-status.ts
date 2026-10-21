export type InputCountingStatus = { source: "sdk" | "estimate"; note: string };
const statuses = new Map<string, InputCountingStatus>();
export function recordInputCountingStatus(provider: string, modelId: string, status: InputCountingStatus): void {
  if (statuses.size >= 128) statuses.delete(statuses.keys().next().value!);
  statuses.set(`${provider}\0${modelId}`, status);
}
export function inputCountingStatuses(): Record<string, InputCountingStatus> {
  return Object.fromEntries(statuses);
}
