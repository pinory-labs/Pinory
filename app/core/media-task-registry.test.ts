import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import test from "node:test";
import {
  createMediaTaskRequestHash,
  MediaTaskRegistry,
  type MediaTaskExecutionResult,
  type MediaTaskRecord
} from "./media-task-registry.ts";

test("deduplicates concurrent media submissions and persists no request payload", async () => {
  const fixture = createFixture();
  let resolveRun!: (result: MediaTaskExecutionResult) => void;
  let runCount = 0;
  let deliveryCount = 0;
  const requestHash = createMediaTaskRequestHash({
    prompt: "private prompt that must not be persisted",
    input: "data:image/png;base64,private-image-payload"
  });
  const run = async () => {
    runCount += 1;
    return new Promise<MediaTaskExecutionResult>((resolve) => {
      resolveRun = resolve;
    });
  };

  try {
    const first = fixture.registry.submit({
      kind: "image",
      sessionId: "session-1",
      anchorEntryId: "branch-anchor-1",
      cwd: fixture.root,
      requestHash,
      model: "provider/image",
      timeoutMs: 60_000,
      run,
      deliver: () => {
        deliveryCount += 1;
        return true;
      }
    });
    const duplicate = fixture.registry.submit({
      kind: "image",
      sessionId: "session-1",
      anchorEntryId: "branch-anchor-1",
      cwd: fixture.root,
      requestHash,
      model: "provider/image",
      timeoutMs: 60_000,
      run,
      deliver: () => true
    });

    await waitFor(() => runCount === 1);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.record.id, first.record.id);
    assert.equal(runCount, 1);

    const storedWhileRunning = readFileSync(fixture.storeFile, "utf8");
    assert.equal(storedWhileRunning.includes("private prompt"), false);
    assert.equal(storedWhileRunning.includes("private-image-payload"), false);
    assert.equal(storedWhileRunning.includes(requestHash), true);
    assert.equal(storedWhileRunning.includes("branch-anchor-1"), true);

    fixture.registry.releaseDelivery(first.record.id);
    resolveRun({
      filePath: join(fixture.root, "Attachments", "result.png"),
      projectPath: "Attachments/result.png",
      mimeType: "image/png"
    });
    const completed = await first.completion;
    assert.equal(completed?.status, "succeeded");
    assert.equal(completed?.output?.projectPath, "Attachments/result.png");
    assert.equal(deliveryCount, 1);
  } finally {
    fixture.cleanup();
  }
});

test("cancellation is explicit and keeps unknown upstream state", async () => {
  const fixture = createFixture();
  try {
    const submitted = fixture.registry.submit({
      kind: "video",
      sessionId: "session-cancel",
      cwd: fixture.root,
      requestHash: createMediaTaskRequestHash({ prompt: "cancel me" }),
      model: "provider/video",
      timeoutMs: 60_000,
      run: (signal, updatePhase) => {
        updatePhase("waiting_upstream");
        return new Promise<MediaTaskExecutionResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true });
        });
      },
      deliver: () => true
    });
    await waitFor(() => fixture.registry.get(submitted.record.id)?.phase === "waiting_upstream");
    fixture.registry.releaseDelivery(submitted.record.id);
    const cancelling = fixture.registry.cancel(submitted.record.id, "session-cancel");
    assert.equal(cancelling?.status, "cancelling");
    const completed = await submitted.completion;
    assert.equal(completed?.status, "cancelled");
    assert.equal(completed?.upstreamState, "unknown");
  } finally {
    fixture.cleanup();
  }
});

test("cancelling a queued task never invokes its upstream runner", async () => {
  const fixture = createFixture(false);
  let scheduled: (() => void) | undefined;
  let runCount = 0;
  const registry = new MediaTaskRegistry({
    storeFile: fixture.storeFile,
    schedule: (work) => {
      scheduled = work;
    }
  });

  try {
    const submitted = registry.submit({
      kind: "image",
      sessionId: "session-queued-cancel",
      cwd: fixture.root,
      requestHash: createMediaTaskRequestHash({ prompt: "cancel before dispatch" }),
      model: "provider/image",
      timeoutMs: 60_000,
      run: async () => {
        runCount += 1;
        throw new Error("runner should not execute");
      },
      deliver: () => true
    });
    const cancelling = registry.cancel(submitted.record.id, "session-queued-cancel");
    assert.equal(cancelling?.upstreamState, "not_sent");
    scheduled?.();

    const completed = await submitted.completion;
    assert.equal(runCount, 0);
    assert.equal(completed?.status, "cancelled");
    assert.equal(completed?.upstreamState, "not_sent");
  } finally {
    fixture.cleanup();
  }
});

test("enforces one end-to-end timeout for a detached task", async () => {
  const fixture = createFixture();
  try {
    const submitted = fixture.registry.submit({
      kind: "video",
      sessionId: "session-timeout",
      cwd: fixture.root,
      requestHash: createMediaTaskRequestHash({ prompt: "slow video" }),
      model: "provider/video",
      timeoutMs: 20,
      run: (signal, updatePhase) => {
        updatePhase("waiting_upstream");
        return new Promise<MediaTaskExecutionResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
        });
      },
      deliver: () => true
    });

    const completed = await submitted.completion;
    assert.equal(completed?.status, "timed_out");
    assert.equal(completed?.upstreamState, "unknown");
    assert.match(completed?.error ?? "", /等待超过 1 秒/);
  } finally {
    fixture.cleanup();
  }
});

test("keeps completed upstream state when saving the generated file fails", async () => {
  const fixture = createFixture();
  try {
    const submitted = fixture.registry.submit({
      kind: "image",
      sessionId: "session-save-failure",
      cwd: fixture.root,
      requestHash: createMediaTaskRequestHash({ prompt: "save failure" }),
      model: "provider/image",
      timeoutMs: 60_000,
      run: async (_signal, updatePhase) => {
        updatePhase("waiting_upstream");
        updatePhase("saving_result", "completed");
        throw Object.assign(new Error("disk full"), { code: "PINORY_MEDIA_OUTPUT_SAVE_ERROR" });
      },
      deliver: () => true
    });

    const completed = await submitted.completion;
    assert.equal(completed?.status, "failed");
    assert.equal(completed?.phase, "saving_failed");
    assert.equal(completed?.upstreamState, "completed");
  } finally {
    fixture.cleanup();
  }
});

test("recovers an in-flight task as interrupted and delivers it once", () => {
  const fixture = createFixture(false);
  const now = new Date().toISOString();
  const persisted: MediaTaskRecord = {
    id: "media-recover",
    kind: "image",
    sessionId: "session-recover",
    cwd: fixture.root,
    requestHash: "request-hash",
    model: "provider/image",
    status: "running",
    phase: "waiting_upstream",
    timeoutMs: 900_000,
    createdAt: now,
    startedAt: now,
    updatedAt: now,
    upstreamState: "unknown",
    delivery: "held"
  };
  writeFileSync(fixture.storeFile, `${JSON.stringify({ version: 1, tasks: [persisted] }, null, 2)}\n`, "utf8");

  try {
    const recoveredRegistry = new MediaTaskRegistry({ storeFile: fixture.storeFile });
    const recovered = recoveredRegistry.get("media-recover");
    assert.equal(recovered?.status, "interrupted");
    assert.equal(recovered?.upstreamState, "unknown");
    assert.equal(recovered?.delivery, "pending");

    let delivered = 0;
    assert.equal(recoveredRegistry.deliverPending("session-recover", () => {
      delivered += 1;
      return true;
    }), 1);
    assert.equal(recoveredRegistry.deliverPending("session-recover", () => true), 0);
    assert.equal(delivered, 1);
  } finally {
    fixture.cleanup();
  }
});

test("recovers from the last valid backup when the primary ledger is malformed", () => {
  const fixture = createFixture(false);
  const registry = new MediaTaskRegistry({ storeFile: fixture.storeFile, schedule: () => undefined });

  try {
    const submitted = registry.submit({
      kind: "image",
      sessionId: "session-backup",
      cwd: fixture.root,
      requestHash: createMediaTaskRequestHash({ prompt: "backup recovery" }),
      model: "provider/image",
      timeoutMs: 60_000,
      run: async () => ({ filePath: "unused", projectPath: "unused", mimeType: "image/png" }),
      deliver: () => true
    });
    registry.releaseDelivery(submitted.record.id);
    writeFileSync(fixture.storeFile, "{broken", "utf8");

    const recoveredRegistry = new MediaTaskRegistry({ storeFile: fixture.storeFile });
    const recovered = recoveredRegistry.get(submitted.record.id);
    assert.equal(recovered?.status, "interrupted");
    assert.equal(recovered?.delivery, "pending");
    assert.doesNotThrow(() => JSON.parse(readFileSync(fixture.storeFile, "utf8")));
  } finally {
    fixture.cleanup();
  }
});

test("refuses to replace a damaged ledger when neither snapshot can be recovered", () => {
  const fixture = createFixture(false);
  try {
    mkdirSync(dirname(fixture.storeFile), { recursive: true });
    writeFileSync(fixture.storeFile, "{damaged-primary");
    writeFileSync(`${fixture.storeFile}.bak`, "{damaged-backup");
    assert.throws(() => new MediaTaskRegistry({ storeFile: fixture.storeFile }), /original files have been preserved/);
    assert.equal(readFileSync(fixture.storeFile, "utf8"), "{damaged-primary");
    assert.equal(readFileSync(`${fixture.storeFile}.bak`, "utf8"), "{damaged-backup");
  } finally { fixture.cleanup(); }
});

test("refuses dispatch and rolls back memory state when the initial ledger cannot be written", () => {
  const fixture = createFixture(false);
  const unwritableStore = join(fixture.root, "ledger-directory");
  const registry = new MediaTaskRegistry({ storeFile: unwritableStore });
  mkdirSync(unwritableStore);

  try {
    assert.throws(() => registry.submit({
      kind: "image",
      sessionId: "session-ledger-failure",
      cwd: fixture.root,
      requestHash: createMediaTaskRequestHash({ prompt: "must not dispatch" }),
      model: "provider/image",
      timeoutMs: 60_000,
      run: async () => ({ filePath: "unused", projectPath: "unused", mimeType: "image/png" }),
      deliver: () => true
    }), /未向上游提交/);
    assert.equal(registry.hasActiveForSession("session-ledger-failure"), false);
  } finally {
    fixture.cleanup();
  }
});

function createFixture(createRegistry = true) {
  const root = mkdtempSync(join(tmpdir(), "pinory-media-task-"));
  const storeFile = join(root, "media-tasks.json");
  return {
    root,
    storeFile,
    registry: createRegistry
      ? new MediaTaskRegistry({ storeFile, schedule: (work) => setImmediate(work) })
      : null as unknown as MediaTaskRegistry,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 5));
  }
  throw new Error("condition was not met");
}
