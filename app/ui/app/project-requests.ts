import { onScopeDispose, watch, type Ref } from "vue";

/** Async project reads may publish only within the project lifetime that started them. */
export function useProjectRequests(projectId: Ref<string>) {
  let generation = 0, disposed = false;
  const sequences = new Map<string, number>();
  watch(projectId, () => { generation++; sequences.clear(); }, { flush: "sync" });
  onScopeDispose(() => { disposed = true; generation++; });
  return {
    begin(name: string) {
      const id = projectId.value, epoch = generation, sequence = (sequences.get(name) ?? 0) + 1;
      sequences.set(name, sequence);
      return { projectId: id, current: () => !disposed && id === projectId.value && epoch === generation && sequences.get(name) === sequence };
    }
  };
}
