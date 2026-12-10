// A read-only contract example, not a browser engine.
export function callBrowser({ body, context, signal }) {
  signal.throwIfAborted();
  if (body.name === "browser_environment") {
    const environment = { provider: context.extensionId, connected: false };
    return { content: [{ type: "text", text: JSON.stringify(environment) }], structuredContent: environment };
  }
  return { isError: true, content: [{ type: "text", text: `Unsupported browser tool: ${body.name}` }] };
}
