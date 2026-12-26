import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { ThemeDataSnapshot } from "../../shared/workspace-theme-data.ts";
import { WorkspacePresentationError } from "./workspace-presentation.ts";
import { WorkspaceThemeLayout } from "./workspace-theme-layout.ts";

test("layout recovers from one temporary failure and never retries a changed login", async () => {
  let reads = 0;
  const recovered = new WorkspaceThemeLayout("one", async () => {
    if (!reads++) throw new WorkspacePresentationError(503, "Unavailable");
    return { revision: "saved", data: { width: 42 } };
  });
  const recoveredUpdate = new Promise<void>(resolve => recovered.subscribe(resolve));
  const disconnect = recovered.connect();
  await recoveredUpdate;
  assert.equal(reads, 2);
  assert.equal(recovered.snapshot().ready, true);
  assert.deepEqual(recovered.snapshot().data, { width: 42 });
  disconnect();

  reads = 0;
  const rejected = new WorkspaceThemeLayout("one", async () => {
    reads++;
    throw new WorkspacePresentationError(409, "Session changed");
  });
  const rejectedUpdate = new Promise<void>(resolve => rejected.subscribe(resolve));
  const disconnectRejected = rejected.connect();
  await rejectedUpdate;
  assert.equal(reads, 1);
  assert.equal(rejected.snapshot().error, "themeLayoutReadFailed");
  disconnectRejected();
});

test("rapid changes coalesce and finish against their original project on switch", async () => {
  const writes: ThemeDataSnapshot[] = [];
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const layout = new WorkspaceThemeLayout("one", async (id, signal, change) => {
    assert.equal(id, "one");
    if (!change) return { revision: null, data: {} };
    writes.push(change);
    if (writes.length === 1) await first;
    assert.equal(signal.aborted, false);
    return { ...change, revision: String(writes.length) };
  });
  const disconnect = layout.connect();
  await setImmediate();
  const { set } = layout.snapshot();
  for (let n = 0; n < 50; n++) set("width", n);
  set("other", 30);
  set("other", undefined);
  set("position", [4, 5]);
  assert.deepEqual(layout.snapshot().data, { width: 49, position: [4, 5] });
  assert.equal(writes.length, 1);
  disconnect();
  set("width", 55);
  release();
  await setImmediate();
  assert.deepEqual(writes, [
    { revision: null, data: { width: 0 } },
    { revision: "1", data: { width: 49, position: [4, 5] } },
  ]);
});

test("fast storage batches repeated frames and skips unchanged structured values", async () => {
  const writes: ThemeDataSnapshot[] = [];
  const layout = new WorkspaceThemeLayout("one", async (_id, _signal, change) => {
    if (!change) return { revision: "old", data: { position: [1, 2] } };
    writes.push(change);
    return { ...change, revision: String(writes.length) };
  });
  const disconnect = layout.connect();
  await setImmediate();
  const { set } = layout.snapshot();
  set("position", [1, 2]);
  assert.equal(writes.length, 0);
  for (let n = 0; n < 12; n++) {
    set("position", [n, 2]);
    await Promise.resolve();
  }
  assert.equal(writes.length, 1);
  await new Promise(resolve => setTimeout(resolve, 130));
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1]?.data, { position: [11, 2] });
  disconnect();
});

test("a conflicting writer preserves other keys, and clearing a layout never restores stale data", async () => {
  for (const cleared of ["", "empty", "inherited"]) {
    let reads = 0, writes = 0;
    const layout = new WorkspaceThemeLayout("one", async (_id, _signal, change): Promise<ThemeDataSnapshot> => {
      if (!change) {
        if (!reads++) return { revision: "first", data: { height: 8 } };
        if (cleared === "inherited") return { revision: "global", data: { height: 7 }, inherited: true };
        return cleared ? { revision: null, data: {} } : { revision: "second", data: { height: 10 } };
      }
      if (!writes++) throw new WorkspacePresentationError(409, "Conflict");
      assert.equal(change.revision, "second");
      return { revision: "third", data: change.data };
    });
    const disconnect = layout.connect();
    await setImmediate();
    layout.snapshot().set("width", 42);
    await setImmediate();
    assert.equal(writes, cleared ? 1 : 2);
    assert.deepEqual(layout.snapshot().data, cleared === "inherited" ? { height: 7 } : cleared ? {} : { height: 10, width: 42 });
    assert.equal(layout.snapshot().error, cleared ? "themeLayoutWriteFailed" : undefined);
    disconnect();
  }
});

test("non-JSON and oversized values never enter a saved layout", async () => {
  let writes = 0;
  const layout = new WorkspaceThemeLayout("one", async (_id, _signal, change) => {
    if (change) writes++;
    return { revision: null, data: {} };
  });
  const disconnect = layout.connect();
  await setImmediate();
  for (const value of [new Map(), new Date(), new Uint8Array(12), Array(20).fill("a".repeat(4000))]) {
    layout.snapshot().set("a", value);
    assert.equal(layout.snapshot().error, "themeLayoutWriteFailed");
    assert.deepEqual(layout.snapshot().data, {});
  }
  assert.equal(writes, 0);
  disconnect();
});
