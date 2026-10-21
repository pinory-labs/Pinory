import assert from "node:assert/strict";
import test from "node:test";
import { projectSessionTreeForTransport, pruneHistoryImageBlocks, stripImageDataForTransport } from "./history-images.ts";

test("prunes every persisted image before a new user prompt", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "first" }, { type: "image", data: "AAAA", mimeType: "image/png" }] },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
    { role: "toolResult", content: [{ type: "image", data: "BBBB", mimeType: "image/png" }] }
  ];

  const result = pruneHistoryImageBlocks(messages, { pruneAllImages: true });

  assert.equal(result.prunedBlocks, 2);
  assert.equal(JSON.stringify(messages).includes('"type":"image"'), false);
});

test("keeps current-turn images for steer and follow-up pruning", () => {
  const messages = [
    { role: "user", content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] },
    { role: "assistant", content: [{ type: "text", text: "working" }] }
  ];

  const result = pruneHistoryImageBlocks(messages);

  assert.equal(result.prunedBlocks, 0);
  assert.equal((messages[0]?.content[0] as { type?: string }).type, "image");
});

test("removes image payloads from nested session trees", () => {
  const tree = [{ children: [{ entry: { message: { content: [{ type: "image", data: "payload", mimeType: "image/png" }] } } }] }];
  const projected = stripImageDataForTransport(tree);

  assert.equal(JSON.stringify(projected).includes("payload"), false);
  assert.equal(JSON.stringify(projected).includes("media reference"), true);
});

test("sanitizes deeply nested session trees without recursive stack growth", () => {
  let tree: Record<string, unknown> = {
    message: { content: [{ type: "image", data: "payload", mimeType: "image/png" }] }
  };
  for (let index = 0; index < 12_000; index += 1) {
    tree = { child: tree };
  }

  let projected = stripImageDataForTransport(tree) as Record<string, unknown>;
  for (let index = 0; index < 12_000; index += 1) {
    projected = projected.child as Record<string, unknown>;
  }
  assert.equal(JSON.stringify(projected).includes("payload"), false);
  assert.equal(JSON.stringify(projected).includes("media reference"), true);
});

test("compacts deep linear session trees at the transport boundary", () => {
  let root: Record<string, unknown> = {
    entry: { id: "leaf", message: { content: [{ type: "image", data: "payload", mimeType: "image/png" }] } },
    children: []
  };
  for (let index = 0; index < 12_000; index += 1) {
    root = { entry: { id: `entry-${index}` }, children: [root] };
  }

  const projected = projectSessionTreeForTransport([root]) as Array<{
    entry: { id: string };
    children: unknown[];
    skipped: number;
  }>;
  const serialized = JSON.stringify(projected);

  assert.equal(projected.length, 1);
  assert.equal(projected[0]?.entry.id, "leaf");
  assert.equal(projected[0]?.children.length, 0);
  assert.equal(projected[0]?.skipped, 12_000);
  assert.equal(serialized.includes("payload"), false);
});

test("preserves branch order and skipped counts while compacting session trees", () => {
  const tree = [{
    entry: { id: "root" },
    children: [{
      entry: { id: "branch" },
      children: [
        { entry: { id: "left-middle" }, children: [{ entry: { id: "left-leaf" }, children: [] }] },
        { entry: { id: "right-leaf" }, children: [] }
      ]
    }]
  }];

  const projected = projectSessionTreeForTransport(tree) as Array<{
    entry: { id: string };
    children: Array<{ entry: { id: string }; skipped?: number }>;
    skipped?: number;
  }>;

  assert.equal(projected[0]?.entry.id, "branch");
  assert.equal(projected[0]?.skipped, 1);
  assert.deepEqual(projected[0]?.children.map((node) => node.entry.id), ["left-leaf", "right-leaf"]);
  assert.equal(projected[0]?.children[0]?.skipped, 1);
  assert.equal(projected[0]?.children[1]?.skipped, undefined);
});

test("does not expose legacy session bookmark labels in the branch tree", () => {
  const projected = projectSessionTreeForTransport([{
    label: "Old bookmark",
    entry: { id: "root", label: "Old entry bookmark" },
    children: [{ entry: { id: "leaf" }, children: [] }]
  }]) as Array<{ label?: string; entry: Record<string, unknown>; children: unknown[] }>;

  assert.equal(projected[0]?.label, undefined);
  assert.equal(projected[0]?.entry.label, undefined);
  assert.equal(JSON.stringify(projected).includes("Old bookmark"), false);
  assert.equal(JSON.stringify(projected).includes("Old entry bookmark"), false);
});
