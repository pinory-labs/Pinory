import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeContext, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/google-generative-ai";
import { Type } from "@earendil-works/pi-ai/compat";
import { convertToLlm, SessionManager } from "@earendil-works/pi-coding-agent";

const original = "Make the site accessible.\nKeep the existing navigation and the French copy.";
const falseSummary = "The original user prompt is not present.";
const user = (s: SessionManager, content: string) => s.appendMessage({ role: "user", content, timestamp: 1 });
function assistant(stopReason: "toolUse" | "stop", id = "call"): AssistantMessage {
  return { role: "assistant", api: "google-generative-ai", provider: "fixture", model: "gemini-fixture", timestamp: 2,
    stopReason, content: stopReason === "stop" ? [{ type: "text", text: "Done." }] : [{ type: "toolCall", id, name: "read", arguments: { path: "fixture" } }],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
function toolStep(s: SessionManager, id = "call") {
  const cut = s.appendMessage(assistant("toolUse", id));
  s.appendMessage({ role: "toolResult", toolCallId: id, toolName: "read", isError: false, content: [{ type: "text", text: "result" }], timestamp: 3 });
  return cut;
}
const messages = (s: SessionManager) => convertToLlm(s.buildSessionProjection().messages);
function userTexts(s: SessionManager) {
  return messages(s).flatMap(m => m.role !== "user" ? [] : typeof m.content === "string" ? [m.content]
    : m.content.flatMap(b => b.type === "text" ? [b.text] : []));
}

test("open-turn text survives a false checkpoint and restart without changing later Gemini request prefixes", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-open-turn-"));
  const requests: { contents: unknown[]; systemInstruction?: unknown; tools?: unknown }[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"request captured"}}');
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const addr = server.address(); assert.ok(addr && typeof addr === "object");
    const model: Model<"google-generative-ai"> = { id: "gemini-fixture", name: "fixture", provider: "fixture", api: "google-generative-ai",
      baseUrl: `http://127.0.0.1:${addr.port}/v1beta`, input: ["text"], reasoning: false, contextWindow: 16000, maxTokens: 1000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    async function capture(s: SessionManager) {
      const before = requests.length;
      const context = normalizeContext({ systemPrompt: "Keep shared instructions stable.", messages: messages(s),
        tools: [{ name: "read", description: "Read a file.", parameters: Type.Object({ path: Type.String() }) }] });
      await streamSimple(model, context, { apiKey: "fixture", maxRetries: 0 }).result();
      assert.equal(requests.length, before + 1);
      return requests[before]!;
    }
    let s = SessionManager.create(root, root);
    user(s, "Previous finished task."); s.appendMessage(assistant("stop"));
    user(s, original); toolStep(s, "first");
    const update = "Also keep the search keyboard shortcut.";
    user(s, update); const cut = toolStep(s, "second");
    const uncompressed = await capture(s);
    s.appendCompaction(falseSummary, cut, 100000);
    const first = await capture(s);
    assert.ok(first.tools && first.systemInstruction);
    assert.deepEqual(first.tools, uncompressed.tools);
    assert.deepEqual(first.systemInstruction, uncompressed.systemInstruction);
    const active = userTexts(s).join("\n");
    assert.ok(active.includes(original) && active.includes(update) && !active.includes("Previous finished task."));
    assert.ok(active.indexOf(original) < active.indexOf(update));
    assert.equal(active.split(original).length, 2);
    s = SessionManager.open(s.getSessionFile()!);
    assert.deepEqual(await capture(s), first, "reopening the checkpoint must reproduce the same request body");
    toolStep(s, "third");
    const second = await capture(s);
    const prefix = (body: typeof first, length: number) => JSON.stringify({ ...body, contents: body.contents.slice(0, length) });
    assert.equal(prefix(second, first.contents.length), JSON.stringify(first));
    s.appendMessage(assistant("stop")); user(s, "Next task");
    const third = await capture(s);
    assert.equal(prefix(third, second.contents.length), JSON.stringify(second));
    assert.equal(s.getEntries().filter(e => e.type === "message" && e.message.role === "user").length, 4);
    s.appendCompaction("New checkpoint", toolStep(s, "fourth"), 100000);
    assert.ok(!userTexts(s).join("").includes(original));
    assert.ok(userTexts(s).join("").includes("Next task"));
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("repeated checkpoints respect retained, edited, omitted and branched user input", () => {
  const s = SessionManager.inMemory();
  const start = user(s, original);
  toolStep(s); const steering = user(s, "Steer");
  s.appendCompaction(falseSummary, steering, 1000);
  assert.equal(userTexts(s).join("").split("Steer").length, 2);
  assert.ok(userTexts(s).join("").includes(original));
  s.appendContextEdit(start, { content: "Corrected requirement" });
  s.appendCompaction(falseSummary, toolStep(s, "new"), 2000);
  assert.ok(!userTexts(s).join("").includes(original));
  assert.ok(userTexts(s).join("").includes("Corrected requirement"));
  const fork = s.getLeafId()!;
  s.appendContextEdit(start, null);
  assert.ok(!userTexts(s).join("").includes("Corrected requirement"));
  s.branch(fork);
  assert.ok(userTexts(s).join("").includes("Corrected requirement"));
  s.branch(start); s.appendMessage(assistant("stop")); user(s, "Sibling branch");
  s.appendCompaction(falseSummary, toolStep(s), 1000);
  assert.ok(userTexts(s).join("").includes("Sibling branch"));
  assert.ok(!userTexts(s).join("").includes("Steer"));
});

test("whole-context recovery explicitly excerpts oversized input and does not reload image bytes", () => {
  const s = SessionManager.inMemory();
  const text = "Keep this opening " + "x".repeat(20000) + " and this ending.";
  s.appendMessage({ role: "user", content: [{ type: "text", text }, { type: "image", mimeType: "image/png", data: "PRIVATE_IMAGE_BYTES" }], timestamp: 1 });
  toolStep(s); s.appendCompaction(falseSummary, null, 90000);
  const sent = JSON.stringify(messages(s));
  assert.match(sent, /Keep this opening.*Middle omitted.*and this ending/);
  assert.doesNotMatch(sent, /PRIVATE_IMAGE_BYTES/);
  assert.ok(sent.length < 5000 && JSON.stringify(s.getEntries()).includes(text));
});
