import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod/v4";

const servers = new Map(), resourceUri = "ui://pinory-notes-example/notes.html", stateUri = "notes://project/current";
const result = value => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });
export function handleMcp(request, context) {
  let handler = servers.get(context.projectDir);
  if (!handler) {
    const directory = context.pinory.data.project;
    if (!directory) throw new Error("Project data directory is unavailable in this execution context");
    const file = join(directory, "note.json");
    const read = () => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { text: "", revision: "empty" };
    handler = createMcpHandler(() => {
      const server = new McpServer({ name: context.extensionId, version: "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"], capabilities: { resources: { subscribe: true } } });
      server.registerResource("view", resourceUri, { mimeType: "text/html;profile=mcp-app" }, uri => ({ contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(join(context.packageDir, "ui/index.html"), "utf8") }] }));
      server.registerResource("note", stateUri, { mimeType: "application/json" }, uri => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(read()) }] }));
      server.registerTool("notes.read", { description: "Read this project's note and revision", inputSchema: z.object({}), annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri } } }, () => result(read()));
      server.registerTool("notes.save", { description: "Save a note with revision conflict detection", inputSchema: z.object({ text: z.string().max(100000), expectedRevision: z.string() }), _meta: { ui: { resourceUri } } }, input => {
        if (input.expectedRevision !== read().revision) throw new Error("笔记已有更新，请保留草稿并重新读取。");
        const value = { text: input.text, revision: randomUUID() };
        mkdirSync(directory, { recursive: true });
        const stage = join(directory, `${randomUUID()}.tmp`); writeFileSync(stage, JSON.stringify(value)); renameSync(stage, file);
        handler.notify.resourceUpdated(stateUri); return result(value);
      });
      return server;
    }, { legacy: "reject", responseMode: "auto" });
    servers.set(context.projectDir, handler);
  }
  return handler.fetch(request);
}
