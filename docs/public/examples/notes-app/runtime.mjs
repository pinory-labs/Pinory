import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { readNote, saveNote, notifyNoteChanged, onNoteChanged } from "./note-store.mjs";

const servers = new Map(), resourceUri = "ui://pinory-notes-example/notes.html", stateUri = "notes://project/current";
const result = value => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });
export function handleMcp(request, context) {
  let handler = servers.get(context.projectDir);
  if (!handler) {
    const read = () => readNote(context);
    handler = createMcpHandler(() => {
      const server = new McpServer({ name: context.extensionId, version: "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"], capabilities: { resources: { subscribe: true } } });
      server.registerResource("view", resourceUri, { mimeType: "text/html;profile=mcp-app" }, uri => ({ contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(join(context.packageDir, "ui/index.html"), "utf8") }] }));
      server.registerResource("note", stateUri, { mimeType: "application/json" }, uri => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(read()) }] }));
      server.registerTool("notes.read", { description: "Read this project's note and revision", inputSchema: z.object({}), annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri } } }, () => result(read()));
      server.registerTool("notes.save", { description: "Save a note with revision conflict detection", inputSchema: z.object({ text: z.string().max(100000), expectedRevision: z.string() }), _meta: { ui: { resourceUri } } }, async input => {
        const value = saveNote(context, input);
        await notifyNoteChanged(context);
        return result(value);
      });
      return server;
    }, { legacy: "reject", responseMode: "auto" });
    onNoteChanged(context, () => handler.notify.resourceUpdated(stateUri));
    servers.set(context.projectDir, handler);
  }
  return handler.fetch(request);
}
