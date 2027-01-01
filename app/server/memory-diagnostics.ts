import { constants, PerformanceObserver, type PerformanceEntry } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import { sessionMetadataStats } from "../core/session-metadata.ts";
import { sessionLookupStats } from "../core/session-reader.ts";
import { readyRpcManager } from "../core/runtime-loader.ts";
import type { SessionHistory } from "./session-history.ts";

/** Opt-in operator logs. Never exposes a network endpoint or triggers collection. */
export function startMemoryDiagnostics(historyStats: SessionHistory["stats"]) {
  if (process.env.PINORY_MEMORY_DIAGNOSTICS !== "1") return () => {};
  let majorGcCount = 0, heapAfterObservedMajorGcBytes: number | null = null, lastMajorGcAt = 0;
  const observer = new PerformanceObserver(list => {
    const major = list.getEntries().filter(entry =>
      ((entry as PerformanceEntry & { detail?: { kind?: number } }).detail?.kind ?? 0) === constants.NODE_PERFORMANCE_GC_MAJOR);
    if (!major.length) return;
    majorGcCount += major.length;
    // The observer runs after GC, not at the exact moment collection ended.
    heapAfterObservedMajorGcBytes = getHeapStatistics().used_heap_size;
    lastMajorGcAt = Date.now();
  });
  observer.observe({ entryTypes: ["gc"] });
  const report = () => {
    const { rss, heapTotal, heapUsed, external, arrayBuffers } = process.memoryUsage();
    console.info(`[Pinory] memory ${JSON.stringify({
      uptimeSeconds: Math.floor(process.uptime()), rssBytes: rss, heapTotalBytes: heapTotal, heapUsedBytes: heapUsed,
      externalBytes: external, arrayBufferBytes: arrayBuffers, majorGcCount, heapAfterObservedMajorGcBytes,
      majorGcSampleAgeSeconds: lastMajorGcAt ? Math.floor((Date.now() - lastMajorGcAt) / 1000) : null,
      lookup: sessionLookupStats(), titles: sessionMetadataStats(), history: historyStats(),
      agentRuntime: readyRpcManager()?.agentRuntimeStats(),
    })}`);
  };
  report();
  const interval = setInterval(report, 60_000);
  interval.unref();
  return () => { clearInterval(interval); observer.disconnect(); };
}
