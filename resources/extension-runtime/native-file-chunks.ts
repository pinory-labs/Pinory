import { open } from "node:fs/promises";

export async function* nativeFileChunks(path: string, { signal }: { signal?: AbortSignal } = {}): AsyncGenerator<Buffer> {
  signal?.throwIfAborted();
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    const end = info.isFile() && info.size > 0 ? info.size - 1 : undefined;
    signal?.throwIfAborted();
    for await (const chunk of handle.createReadStream({ end, autoClose: false })) {
      signal?.throwIfAborted();
      yield chunk;
    }
  } finally { await handle.close(); }
}
