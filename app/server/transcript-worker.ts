import { join } from "node:path";
import { statSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { closeAgentStateAt } from "../core/agent-state.ts";
import { loadPiSessionStore } from "../core/pi-session-store.ts";
import { sessionLocation } from "../core/session-location.ts";
import { TranscriptIndexError, transcriptIndexStats, transcriptThreshold } from "../core/transcript-index.ts";
import { indexedChatProjection, indexedTreeSnapshot, piSessionProjection, piTreeSnapshot, windowSessionProjection } from "./session-message-projection.ts";
import type { TranscriptActivity, TranscriptJob } from "./transcript-reader.ts";

const port = parentPort!;
const pi = await loadPiSessionStore();
const compatibilityLimit = 8 * 1024 * 1024;

port.on("message", (request: TranscriptJob & { id: number }) => {
  const { id, file, leaf, cursor, limit, max, tree } = request;
  const owner = sessionLocation(file);
  if (!owner) { port.postMessage({ id }); return; }
  const before = transcriptIndexStats();
  let retries = 0, compatibilityReads = 0;
  const activity = (): TranscriptActivity => {
    const after = transcriptIndexStats();
    return { scannedBytes: after.scannedBytes - before.scannedBytes, readBytes: after.readBytes - before.readBytes,
      builds: after.builds - before.builds, hits: after.hits - before.hits, retries, compatibilityReads };
  };
  try {
    let value;
    try {
      for (;;) {
        try {
          value = tree ? indexedTreeSnapshot(file) : indexedChatProjection(file, leaf, cursor, limit, max, pi.buildSessionContext);
          break;
        } catch (error) {
          if (!(error instanceof TranscriptIndexError)) throw error;
          if (!retries && (error.reason === "repair" || error.reason === "changed")) { retries++; continue; }
          if (!["legacy", "invalid", "repair"].includes(error.reason) || statSync(file).size > compatibilityLimit) throw error;
          compatibilityReads++;
          if (tree) { value = piTreeSnapshot(pi, file); break; }
          const compatibility = piSessionProjection(pi, file, leaf, false);
          compatibility.pathProjection = windowSessionProjection(compatibility.pathProjection, cursor, limit, max);
          value = compatibility;
          break;
        }
      }
      if (!value && statSync(file).size >= transcriptThreshold) throw new TranscriptIndexError("changed");
    }
    finally { closeAgentStateAt(join(owner.projectDir, ".pi", "pinory")); }
    port.postMessage({ id, value, activity: activity() });
  } catch (error) {
    port.postMessage({ id, failure: error instanceof TranscriptIndexError ? error.reason : "unavailable", activity: activity() });
  }
});
