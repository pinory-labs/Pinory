import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function respond(message, send, modern = false) {
  if (message.id === undefined) return;
  const reply = result => send({ jsonrpc: "2.0", id: message.id, result: modern ? {
    resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": { name: "fixture", version: "1" } }, ...result
  } : result });
  const params = message.params ?? {};
  if (message.method === "server/discover") return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: { subscribe: true } } });
  if (message.method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } });
  if (message.method === "tools/list") return reply({
    tools: [{ name: params.cursor ? "second" : "first", inputSchema: { type: "object" } }],
    ...(params.cursor ? {} : { nextCursor: "next" }), ttlMs: 0, cacheScope: "private"
  });
  if (message.method === "resources/list") return reply({ resources: [{ name: "item", uri: "fixture://item" }] });
  if (message.method === "resources/read") return reply({ contents: [{ uri: params.uri, text: "fixture" }] });
  if (message.method === "subscriptions/listen") {
    const _meta = { "io.modelcontextprotocol/subscriptionId": message.id };
    send({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged", params: { _meta, notifications: params.notifications } });
    send({ jsonrpc: "2.0", method: "notifications/resources/updated", params: { _meta, uri: "fixture://item" } });
    return;
  }
  if (message.method === "tools/call") {
    if (params.name === "input") return reply({ resultType: "input_required", requestState: "submitted" });
    if (params.name === "mismatch") return send({ jsonrpc: "2.0", id: message.id, error: { code: -32020, message: "header mismatch" } });
    if (params.name === "disconnect") return process.exit(0);
    const token = params._meta?.progressToken;
    if (token !== undefined) send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: 1, total: 1 } });
    if (params.name === "hang") return;
    return reply({ content: [{ type: "text", text: "ok" }], structuredContent: { metadata: params._meta?.fixture, version: params._meta?.["io.modelcontextprotocol/protocolVersion"] } });
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unsupported" } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [modern, log] = process.argv.slice(2);
  appendFileSync(log, "start\n");
  createInterface({ input: process.stdin }).on("line", line => {
    const message = JSON.parse(line);
    if (message.method === "tools/call") appendFileSync(log, `${message.params.name}\n`);
    if (message.method === "notifications/cancelled") appendFileSync(log, "cancelled\n");
    respond(message, result => process.stdout.write(`${JSON.stringify(result)}\n`), modern === "modern");
  }).on("close", () => process.exit());
}
