import type { ServerResponse } from "node:http";
import type { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { maxBotWorkBytes, maxBotWorkEntries, type BotWorkEntry } from "./workspace-contract.ts";
import { writeBotFileHeaders } from "./wire.ts";

export const maxBotArchiveBytes = maxBotWorkBytes + maxBotWorkEntries * 2300 + 1024;
type Workspace = {
  entries: readonly BotWorkEntry[];
  open: (name: string, size: number, signal: AbortSignal) => Promise<import("node:fs").ReadStream>;
  release: () => void;
};

/** Stream the committed engineering snapshot. Never package source or extension mounts. */
export async function sendBotWorkspace(response: ServerResponse, workspace: Workspace) {
  const disconnect = new AbortController();
  const abort = () => disconnect.abort();
  response.once("close", abort);
  const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(120_000)]);
  const zip = new ZipFile();
  const output = zip.outputStream as PassThrough;
  try {
    for (const entry of workspace.entries) {
      if (entry.sha === null) { zip.addEmptyDirectory(entry.name); continue; }
      zip.addReadStreamLazy(entry.name, { compress: false, size: entry.size, mode: entry.executable ? 0o100755 : 0o100644 },
        callback => { void workspace.open(entry.name, entry.size, signal).then(
          stream => callback(null, stream), error => callback(error, output)); });
    }
    // With stored, size-known entries, yazl calculates the length before
    // opening file streams. Its declarations omit the callback argument.
    const size = await new Promise<number>((done, reject) => {
      zip.once("error", reject);
      zip.end({ forceZip64Format: false, comment: "" }, done as () => void);
    });
    if (size < 0 || size > maxBotArchiveBytes) throw new Error("工程超出导出上限");
    signal.throwIfAborted();
    writeBotFileHeaders(response, "Bot 工程.zip", size);
    zip.on("error", error => output.destroy(error));
    await pipeline(output, response, { signal });
  } finally {
    abort();
    output.destroy();
    response.off("close", abort);
    workspace.release();
  }
}
