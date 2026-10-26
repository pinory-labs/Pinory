/** Service replies are small state transitions, never unbounded business output. */
export async function readServiceResponse(response: Response): Promise<any> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    if (reader) for (;;) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.length;
      if (size > 64 * 1024) throw new Error("Background service response exceeds 64 KiB");
      chunks.push(chunk.value);
    }
    if (!response.ok) throw new Error(`Background service returned HTTP ${response.status}`);
    const text = Buffer.concat(chunks).toString("utf8");
    const result = text.trim() ? JSON.parse(text) : {};
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid background service response");
    return result;
  } finally { await reader?.cancel().catch(() => {}); reader?.releaseLock(); }
}
