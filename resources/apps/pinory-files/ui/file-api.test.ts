import assert from "node:assert/strict";
import test from "node:test";
import { fetchProjectDirectory, invalidateDirectoryCache } from "./file-api.ts";
import { installFilesClient } from "./client.ts";

test("directory reads deduplicate, retain bounded history and cannot restore stale data after a mutation", async t => {
  installFilesClient({ httpUrl: (_api: string, query: Record<string, string>) => "http://files.test/?" + new URLSearchParams(query) } as any);
  invalidateDirectoryCache();
  const pending: Array<(response: Response) => void> = [];
  let calls = 0, gated = true;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (gated) return await new Promise<Response>(resolve => pending.push(resolve));
    return Response.json({ entries: [], marker: calls });
  });
  const old = fetchProjectDirectory({ projectId: "test", path: "." });
  const duplicate = fetchProjectDirectory({ projectId: "test", path: "." });
  assert.equal(calls, 1, "Concurrent directory readers share one request");
  invalidateDirectoryCache();
  const fresh = fetchProjectDirectory({ projectId: "test", path: "." });
  assert.equal(calls, 2, "A mutation starts a new read despite an older in-flight request");
  pending[1]!(Response.json({ entries: [], marker: "fresh" }));
  await fresh;
  pending[0]!(Response.json({ entries: [], marker: "stale" }));
  await Promise.all([old, duplicate]);
  assert.equal((await fetchProjectDirectory({ projectId: "test", path: "." }) as any).marker, "fresh");
  assert.equal(calls, 2, "Late pre-mutation replies never replace fresh cached data");
  gated = false;
  for (let index = 0; index < 65; index++) await fetchProjectDirectory({ projectId: "test", path: `folder-${index}` });
  const before = calls;
  await fetchProjectDirectory({ projectId: "test", path: "folder-0" });
  assert.equal(calls, before + 1, "Old directories are evicted even while their TTL remains valid");
  invalidateDirectoryCache();
});
