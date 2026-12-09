import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import type { AppMcpContext } from "../../../resources/extension-runtime/app-server.ts";
import type { ExtensionServerApiRequest } from "../../../resources/extension-runtime/host-api-contract.ts";
import type { BotPackageMcp } from "./task-files.ts";

/** The Node HTTP contract is identical to the regular extension Worker. The
 * loopback listener exists only in this task namespace and is never published. */
export async function openPackageBusinessMcp(config: Extract<BotPackageMcp, { transport: "business" }>, context: AppMcpContext) {
  const [{ serveBusinessMcp }, module] = await Promise.all([
    import("../mcp-business-handler.ts"), import(pathToFileURL(config.entry).href),
  ]);
  const handler = module[config.handler] as
    ((request: ExtensionServerApiRequest) => void | Promise<void>) | undefined;
  if (typeof handler !== "function") throw new Error("Bot 扩展 HTTP 入口无效");
  const server = createServer({ requestTimeout: 30_000 }, (request, response) => {
    const abort = new AbortController();
    response.once("close", () => abort.abort());
    void (async () => {
      const path = request.url;
      if (request.method !== "POST" || !path?.startsWith("/") || !config.adapter.tools.some(tool => tool.path === path)) {
        response.writeHead(404).end();
        return;
      }
      await handler({ body: {}, signal: abort.signal, context: { ...context, request, response,
        agentDir: context.pinory.agentDir, apiId: config.adapter.api, url: new URL("http://pinory.business" + path) } });
    })().catch(error => {
      if (response.headersSent) response.destroy();
      else response.writeHead(500, { "content-type": "application/json" })
        .end(JSON.stringify({ error: error instanceof Error ? error.message : "Bot 扩展操作失败" }));
    });
  });
  const mcp = await serveBusinessMcp({ name: context.extensionId, version: config.version, tools: config.adapter.tools,
    dispatch: (tool, request) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${tool.path}`, {
      method: "POST", headers: request.headers, body: request.body, duplex: "half", signal: request.signal, redirect: "error",
    } as RequestInit),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  server.unref();
  return { fetch: mcp.fetch.bind(mcp), close: () => { server.close(); server.closeAllConnections(); } };
}
