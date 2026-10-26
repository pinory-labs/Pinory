import assert from "node:assert/strict";
import test from "node:test";
import { readServiceResponse } from "./extension-service-response.ts";

test("HTTP service responses accept state objects and empty success, reject invalid and oversized states", async () => {
  assert.deepEqual(await readServiceResponse(new Response('{"waitFor":{"requestId":"one"}}')), { waitFor: { requestId: "one" } });
  assert.deepEqual(await readServiceResponse(new Response(null, { status: 204 })), {});
  for (const value of ["[]", "null", '"text"', "invalid-json"]) await assert.rejects(readServiceResponse(new Response(value)));
  await assert.rejects(readServiceResponse(new Response('{"secret":"never reflected"}', { status: 500 })), /^Error: Background service returned HTTP 500$/);
  let cancelled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(65537)); }, cancel() { cancelled = true; } });
  await assert.rejects(readServiceResponse(new Response(stream)), /64 KiB/);
  assert.equal(cancelled, true);
});
