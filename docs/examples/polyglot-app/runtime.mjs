import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod/v4";

const uri = "ui://pinory-polyglot-example/main.html";
// This package chooses a small official MCP adapter. Core does not require this
// adapter: a backend in any language may serve modern MCP directly over stdio.
export function handleMcp(request, context) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: context.extensionId, version: "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"] });
    server.registerResource("view", uri, { mimeType: "text/html;profile=mcp-app" }, resource => ({ contents: [{ uri: resource.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(join(context.packageDir, "ui/index.html"), "utf8") }] }));
    server.registerTool("calculate", { description: "Multiply quantity by unit price using the selected business backend",
      inputSchema: z.object({ quantity: z.number().int().min(0).max(1000000), unitPriceCents: z.number().int().min(0).max(1000000) }),
      annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: uri } }
    }, async input => {
      const config = context.pinory.extensions.readConfigState(
        context.projectDir,
        context.extensionId,
        undefined,
        "app"
      ).effective;
      const native = config.backend === "native";
      const executable = native ? join(context.packageDir, "bin", `worker-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`) : "python";
      const result = await context.pinory.security.runCommand({ executable,
        arguments: [...(native ? [] : [join(context.packageDir, "worker.py")]), JSON.stringify(input)],
        ...(native ? {} : { environment: { language: "python", version: "3.12" } }),
        cwd: context.pinory.data.default, reason: "Run the package's calculation backend", constraints: { timeoutMs: 15000, maxOutputBytes: 65536 } });
      if (result.code !== 0 || result.timedOut) throw Error(result.stderr || "Business backend failed");
      const value = JSON.parse(result.stdout);
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    });
    return server;
  }, { legacy: "reject", responseMode: "auto" }).fetch(request);
}
