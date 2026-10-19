import { join } from "node:path";
import type { ExtensionProjectServiceStartRequest, ExtensionProjectServiceStopRequest, ExtensionServerApiRequest, JsonValue } from "../../extension-runtime/pinory-host.ts";
import { facts, readJson, root, updateJson, writeFact, type FactScope } from "./store.ts";
import { cancel, changeState, decide, recover, runNext, settings, state, submit } from "./review.ts";
import { indexHistory, searchHistory } from "./history.ts";

const services = new Map<string, { controller: AbortController; timer: ReturnType<typeof setInterval>; running?: Promise<void> }>();
export async function startMemory(request: ExtensionProjectServiceStartRequest) {
  const host = request.pinory; if (services.has(host.cwd)) return;
  await recover(host);
  const service = { controller: new AbortController(), timer: undefined as unknown as ReturnType<typeof setInterval>, running: undefined as Promise<void> | undefined };
  const tick = () => {
    if (service.running || service.controller.signal.aborted) return;
    service.running = (async () => {
      await recover(host);
      const config = await settings(host), value = await state(host), now = Date.now();
      const latest = value.sources.at(-1);
      if (config.dream && latest && now - latest.updated >= config.idleMinutes * 60_000 && now - value.lastDream >= config.intervalMinutes * 60_000) {
        await submit(host, "dream", `dream-${Math.floor(now / (config.intervalMinutes * 60_000))}`);
        await changeState(host, value => ({ ...value, lastDream: now }));
      }
      await runNext(host, service.controller.signal);
    })().catch(async error => {
      // A malformed source must be visible without terminating the scheduler.
      await updateJson(join(root(host.data), "service-status.json"), { error: "", at: 0 }, () => ({ error: String(error), at: Date.now() })).catch(() => {});
    }).finally(() => { service.running = undefined; });
  };
  service.timer = setInterval(tick, 5000); service.timer.unref(); services.set(host.cwd, service); tick();
}
export async function stopMemory(request: ExtensionProjectServiceStopRequest) {
  const service = services.get(request.cwd); if (!service) return;
  services.delete(request.cwd); clearInterval(service.timer); service.controller.abort(new Error("记忆插件已停止")); await service.running;
}
export async function handleMemory(request: ExtensionServerApiRequest): Promise<JsonValue> {
  const host = request.context.pinory, body = request.body;
  switch (body.action) {
    case "status": return JSON.parse(JSON.stringify({ facts: await facts(host.data), learning: await state(host), service: await readJson(join(root(host.data), "service-status.json"), { error: "", at: 0 }) }));
    case "save": return writeFact(host.data, body.scope as FactScope, { action: "set", content: String(body.content ?? ""), expectedRevision: String(body.revision ?? ""), signal: request.signal });
    case "review": return JSON.parse(JSON.stringify(await submit(host, "manual", typeof body.key === "string" ? body.key : undefined)));
    case "cancel": await cancel(host, String(body.id)); return { success: true };
    case "decide": await decide(host, String(body.id), body.approve === true); return { success: true };
    case "search": {
      await indexHistory(root(host.data), join(host.agentDir, "sessions"), host.cwd, request.signal);
      return JSON.parse(JSON.stringify(await searchHistory(root(host.data), String(body.query ?? ""))));
    }
    default: throw new Error("Unknown memory operation");
  }
}
