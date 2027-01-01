export type CacheStatus = "reported" | "partial" | "unknown";
export type CacheCoverage = { reported: number; missing: number; input: number; cacheRead: number; cacheWrite: number };
type CacheUsage = { input?: number; cacheRead?: number; cacheWrite?: number; cacheStatus?: unknown; cacheCoverage?: CacheCoverage };

/** Only reported requests contribute to the cache-rate denominator. */
export function aggregateCacheCoverage(usages: Iterable<CacheUsage>, initial?: CacheCoverage): CacheCoverage {
  const result: CacheCoverage = initial ? { ...initial } : { reported: 0, missing: 0, input: 0, cacheRead: 0, cacheWrite: 0 };
  for (const usage of usages) {
    if (usage.cacheCoverage) {
      for (const key of Object.keys(result) as Array<keyof CacheCoverage>) result[key] += usage.cacheCoverage[key];
    } else if ((usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) > 0) {
      if (cacheStatus(usage) !== "reported") { result.missing++; continue; }
      result.reported++; result.input += usage.input ?? 0;
      result.cacheRead += usage.cacheRead ?? 0; result.cacheWrite += usage.cacheWrite ?? 0;
    }
  }
  return result;
}

/** Legacy positive counts prove reporting; a normalized zero does not. */
export function cacheStatus(usage: CacheUsage): CacheStatus {
  if (usage.cacheStatus === "reported" || usage.cacheStatus === "partial" || usage.cacheStatus === "unknown") return usage.cacheStatus;
  return (usage.cacheRead ?? 0) > 0 || (usage.cacheWrite ?? 0) > 0 ? "reported" : "unknown";
}

export function aggregateCacheStatus(usages: readonly CacheUsage[]): CacheStatus {
  return coverageStatus(aggregateCacheCoverage(usages));
}

export function coverageStatus(value: CacheCoverage): CacheStatus {
  return value.reported ? value.missing ? "partial" : "reported" : "unknown";
}

export function formatCacheRate(usage: CacheUsage): string {
  const measured = usage.cacheCoverage ?? usage;
  const total = (measured.input ?? 0) + (measured.cacheRead ?? 0) + (measured.cacheWrite ?? 0);
  if (usage.cacheCoverage && !usage.cacheCoverage.reported) return usage.cacheCoverage.missing ? "未提供统计" : "—";
  if (total <= 0) return "—";
  const status = cacheStatus(usage);
  if (status === "unknown") return "未提供统计";
  if (status === "partial" && !usage.cacheCoverage) return "未提供统计";
  return `${Math.round(((measured.cacheRead ?? 0) / total) * 100)}%`;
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
  return coverageStatus(sessionCacheCoverage(entries));
}

export function sessionCacheCoverage(entries: Iterable<unknown>, initial?: CacheCoverage): CacheCoverage {
  return aggregateCacheCoverage(sessionCacheUsages(entries), initial);
}

function* sessionCacheUsages(entries: Iterable<unknown>): IterableIterator<CacheUsage> {
  for (const value of entries) {
    const entry = record(value);
    if (!entry) continue;
    const message = record(entry.message);
    const usage = entry.type === "usage" || entry.type === "branch_summary" || entry.type === "compaction"
      ? record(entry.usage)
      : entry.type === "message" && (message?.role === "assistant" || message?.role === "toolResult") ? record(message.usage) : undefined;
    if (usage) yield usage as CacheUsage;
  }
}
