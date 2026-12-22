import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { closeAgentStateAt } from "../core/agent-state.ts";
import { sessionLocation } from "../core/session-location.ts";
import { TranscriptPointerCache } from "../core/transcript-index.ts";
import { indexedChatProjection } from "./session-message-projection.ts";
import type { TranscriptRead } from "./transcript-reader.ts";

const port = parentPort!;
const cache = new TranscriptPointerCache();
const pi = await import("@earendil-works/pi-coding-agent");
port.on("message", (request: TranscriptRead & { id: number }) => {
  const { id, file, leaf, cursor, limit, max } = request;
  const owner = sessionLocation(file);
  if (!owner) { port.postMessage({ id }); return; }
  try {
    let value;
    try { value = indexedChatProjection(file, leaf, cursor, limit, max, pi.buildSessionContext, cache); }
    finally { closeAgentStateAt(join(owner.projectDir, ".pi", "pinory")); }
    port.postMessage({ id, value });
  } catch (error) {
    port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
