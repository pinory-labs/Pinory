import { join } from "node:path";
import type { ExtensionServerApiRequest, JsonValue } from "../../extension-runtime/pinory-host.ts";
import { facts, readJson, root, updateJson, writeFact, type FactScope } from "./store.ts";
import { cancel, changeState, decide, recover, runNext, settings, state, submit } from "./review.ts";
import { indexAgentHistory, searchHistory } from "./history.ts";
import { memoryContext, agentRoot } from "./context.ts";
import { nextMemoryWake, scheduleMemory } from "./wakeup.ts";

export async function startMemory(request: ExtensionServerApiRequest) {
  await recover(request.context.pinory); await scheduleMemory(request.context.pinory);
}
export async function runMemory(request: ExtensionServerApiRequest) {
  const host = request.context.pinory;
  try {
    await recover(host);
    const config = await settings(host), value = await state(host), now = Date.now(), latest = value.sources.at(-1);
    if (config.dream && latest && latest.updated > value.lastDream && now - latest.updated >= config.idleMinutes * 60_000 && now - value.lastDream >= config.intervalMinutes * 60_000) {
      await submit(host, "dream", `dream-${latest.agentId}-${Math.floor(now / (config.intervalMinutes * 60_000))}`,latest.agentId);
      await changeState(host, value => ({ ...value, lastDream: now }));
    }
    await runNext(host, request.signal ?? new AbortController().signal);
    const nextRunAt = await nextMemoryWake(host) ?? null;
    const statusFile = join(root(host.data), "service-status.json");
    const previous = await readJson(statusFile, { error: "", at: 0 });
    if (previous.error) await updateJson(statusFile, previous, () => ({ error: "", at: Date.now() }));
    return { nextRunAt };
  } catch (error) {
    await updateJson(join(root(host.data), "service-status.json"), { error: "", at: 0 }, () => ({ error: String(error), at: Date.now() }));
    throw error;
  }
}
export async function handleMemory(request: ExtensionServerApiRequest): Promise<JsonValue> {
  const host = request.context.pinory, body = request.body;
  const agents=await host.agent.list(),agentId=typeof body.agentId==="string"?body.agentId:agents.find(agent=>agent.isDefault)?.id;
  const memory=await memoryContext(host,agentId);
  switch (body.action) {
    case "status": {
      const learning = await state(host);
      return JSON.parse(JSON.stringify({ agents:agents.map(({id,name})=>({id,name})), agentId:memory.agentId,
        facts: await facts(memory.data), learning: { jobs: learning.jobs.filter(job=>job.agentId===memory.agentId), pending: learning.pending },
        service: await readJson(join(root(host.data), "service-status.json"), { error: "", at: 0 }) }));
    }
    case "save": return writeFact(memory.data, body.scope as FactScope, { action: "set", content: String(body.content ?? ""), expectedRevision: String(body.revision ?? ""), signal: request.signal });
    case "review": return JSON.parse(JSON.stringify(await submit(host, "manual", typeof body.key === "string" ? body.key : undefined,memory.agentId)));
    case "cancel": await cancel(host, String(body.id)); return { success: true };
    case "decide": await decide(host, String(body.id), body.approve === true); return { success: true };
    case "search": {
      await indexAgentHistory(host,memory.agentId,request.signal);
      return JSON.parse(JSON.stringify(await searchHistory(agentRoot(memory.data), String(body.query ?? ""))));
    }
    default: throw new Error("Unknown memory operation");
  }
}
