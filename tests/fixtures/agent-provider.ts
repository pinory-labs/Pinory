import { createServer } from "node:http";
import { mkdirSync, writeFileSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { disabledBuiltinExtensions } from "./extension-settings.ts";
import { verificationTemp } from "../verification/context.mjs";

type Message = { role: string; content: string | { type: string; text?: string }[] };

function canonical(file: string): string {
  return existsSync(file) ? realpathSync.native(file) : join(canonical(dirname(file)), relative(dirname(file), file));
}

export function assertAgentFixtureHome(home: string) {
  const target = canonical(resolve(home));
  const production = canonical(resolve(import.meta.dirname, "../../userdata"));
  const under = (root: string, file: string) => {
    const path = relative(root, file);
    return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  };
  const roots = [tmpdir(), process.env.PINORY_TEST_ROOT, verificationTemp()].filter((root): root is string => Boolean(root));
  if (target === production || under(target, production) ||
    !under(target, canonical(join(target, ".pi"))) ||
    !roots.some(root => under(canonical(resolve(root)), target))) {
    throw new Error("Agent provider fixtures require a disposable test home. Run the test via tests/run.mjs.");
  }
}

export async function createAgentProvider(home: string, beforeReply?: (text: string) => Promise<void>) {
  assertAgentFixtureHome(home);
  const requests: { messages: Message[] }[] = [];
  const server = createServer(async (request, response) => {
    try {
      if (request.url !== "/v1/chat/completions") { response.writeHead(404).end(); return; }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: Message[] };
      requests.push(body);
      const latest = body.messages.filter(message => message.role === "user").at(-1)!;
      const text = typeof latest.content === "string" ? latest.content : latest.content.filter(item => item.type === "text").map(item => item.text).join("\n");
      response.writeHead(200, { "content-type": "text/event-stream" });
      const write = (delta: Record<string, unknown>, finish: string | null) => response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture",
        choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } } : {}) })}\n\n`);
      write({ role: "assistant", content: `fixture-reply: ${text.split("\n")[0]}` }, null);
      await beforeReply?.(text);
      write({}, "stop"); response.end("data: [DONE]\n\n");
    } catch (error) { response.destroy(error instanceof Error ? error : new Error(String(error))); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const agent = join(home, ".pi"); mkdirSync(agent, { recursive: true });
  const previous = ["models.json", "settings.json"].map(name => { const path = join(agent, name); return { path, bytes: existsSync(path) ? readFileSync(path) : undefined }; });
  writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, apiKey: "fixture-only",
    models: [{ id: "fixture", reasoning: false, input: ["text"], contextWindow: 64000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ ...disabledBuiltinExtensions(), defaultProvider: "fixture", defaultModel: "fixture" }));
  return { requests, async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); for (const item of previous) { if (item.bytes) writeFileSync(item.path, item.bytes); else rmSync(item.path, { force: true }); } } };
}
