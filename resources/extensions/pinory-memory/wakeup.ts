import type { PinoryHostApi } from "../../extension-runtime/pinory-host.ts";
import { settings, state } from "./review.ts";
import { join } from "node:path";
import { readJson, root, updateJson } from "./store.ts";

export async function nextMemoryWake(host: PinoryHostApi): Promise<number | undefined> {
  const [config, value] = await Promise.all([settings(host), state(host)]);
  if (value.jobs.some(job => job.status === "queued")) return Date.now();
  const running = value.jobs.filter(job => job.status === "running").map(job => job.leaseUntil ?? Date.now());
  const latest = value.sources.at(-1);
  if (config.dream && latest && latest.updated > value.lastDream)
    running.push(Math.max(latest.updated + config.idleMinutes * 60_000, value.lastDream + config.intervalMinutes * 60_000));
  return running.length ? Math.min(...running) : undefined;
}
export async function scheduleMemory(host: PinoryHostApi, strict = true): Promise<void> {
  const statusFile = join(root(host.data), "service-status.json");
  try {
    const dueAt = await nextMemoryWake(host);
    if (dueAt === undefined) await host.background.cancel({ serviceId: "learning", planId: "review" });
    else await host.background.schedule({ serviceId: "learning", planId: "review", dueAt });
    const status = await readJson(statusFile, { error: "", at: 0, scheduling: false });
    if (status.scheduling) await updateJson(statusFile, status, () => ({ error: "", at: Date.now(), scheduling: false }));
  } catch (error) {
    if (strict) throw error;
    // The business write is already committed. A missing scheduling index
    // must not invite the caller to repeat that write.
    await updateJson(statusFile, { error: "", detail: "", at: 0, scheduling: false }, () => ({
      error: "数据已保存，后台尚未同步。", detail: String(error), at: Date.now(), scheduling: true
    })).catch(statusError => console.warn("[Memory] unable to record background synchronization status", statusError));
  }
}
