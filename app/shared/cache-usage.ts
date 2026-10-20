export type CacheStatus = "reported" | "partial" | "unknown";
type CacheUsage = { input?: number; cacheRead?: number; cacheWrite?: number; cacheStatus?: unknown };

/** Legacy positive counts prove reporting; a normalized zero does not. */
export function cacheStatus(usage: CacheUsage): CacheStatus {
  if (usage.cacheStatus === "reported" || usage.cacheStatus === "partial" || usage.cacheStatus === "unknown") return usage.cacheStatus;
  return (usage.cacheRead ?? 0) > 0 || (usage.cacheWrite ?? 0) > 0 ? "reported" : "unknown";
}

export function aggregateCacheStatus(usages: readonly CacheUsage[]): CacheStatus {
  let known = false, unknown = false;
  for (const usage of usages) {
    if ((usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) <= 0) continue;
    const status = cacheStatus(usage);
    known ||= status !== "unknown";
    unknown ||= status !== "reported";
  }
  return known ? unknown ? "partial" : "reported" : "unknown";
}

export function formatCacheRate(usage: CacheUsage): string {
  const total = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  if (total <= 0) return "—";
  const status = cacheStatus(usage);
  if (status === "unknown") return "未提供统计";
  if (status === "partial") return "部分统计缺失";
  return `${Math.round(((usage.cacheRead ?? 0) / total) * 100)}%`;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function numeric(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Inspect protocol usage, without changing provider events or guessing from latency. */
export function providerReportsCache(event: unknown): boolean {
  const e = record(event);
  if (!e) return false;
  const usage = record(e.usage) ?? record(record(e.response)?.usage) ?? record(record(e.message)?.usage);
  if (usage && (numeric(record(usage.prompt_tokens_details)?.cached_tokens)
    || numeric(record(usage.input_tokens_details)?.cached_tokens)
    || numeric(usage.prompt_cache_hit_tokens)
    || numeric(usage.cache_read_input_tokens) || numeric(usage.cache_creation_input_tokens))) return true;
  return numeric(record(e.usageMetadata)?.cachedContentTokenCount);
}

/** Same population as Pi getSessionStats: includes branches and compacted history. */
export function sessionCacheStatus(entries: readonly unknown[]): CacheStatus {
  const usages: CacheUsage[] = [];
  for (const value of entries) {
    const entry = record(value);
    if (!entry) continue;
    const message = record(entry.message);
    const usage = entry.type === "usage" || entry.type === "branch_summary" || entry.type === "compaction"
      ? record(entry.usage)
      : entry.type === "message" && (message?.role === "assistant" || message?.role === "toolResult") ? record(message.usage) : undefined;
    if (usage) usages.push(usage as CacheUsage);
  }
  return aggregateCacheStatus(usages);
}
