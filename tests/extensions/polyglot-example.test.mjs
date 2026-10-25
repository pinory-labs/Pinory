import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";
import { build } from "esbuild";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { handleHttp } from "../../docs/examples/polyglot-app/http.mjs";
import { handleMcp } from "../../docs/examples/polyglot-app/runtime.mjs";

const packageDir = fileURLToPath(new URL("../../docs/examples/polyglot-app/", import.meta.url));
async function fixture(t, backend = "python") {
  const commands = [];
  const context = { projectDir: packageDir, packageDir, extensionId: "pinory-polyglot-example", pinory: {
    data: { default: join(packageDir, "test-data") },
    extensions: { readConfigState(project, id, _, kind) {
      assert.equal(project, context.projectDir); assert.equal(id, context.extensionId); assert.equal(kind, "app");
      return { effective: { backend } };
    } },
    security: { async runCommand(command) {
      commands.push(command);
      const input = JSON.parse(command.arguments.at(-1));
      return { code: 0, stdout: JSON.stringify({ totalCents: input.quantity * input.unitPriceCents, backend }) };
    } },
  } };
  const server = createServer((request, response) => {
    void handleHttp({ context: { ...context, request, response } }).catch(error => response.destroy(error));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); });
  return { context, commands, url: new URL(`http://127.0.0.1:${server.address().port}/calculate`) };
}

for (const backend of ["python", "native"]) {
  test(`polyglot example: HTTP and current MCP use the same ${backend} backend and project`, async t => {
    const f = await fixture(t, backend), input = { quantity: 3, unitPriceCents: 1250 };
    // HTTP works before creating any MCP connection.
    const http = await fetch(f.url, { method: "POST", body: JSON.stringify(input) });
    assert.equal(http.status, 200);
    const { result } = await http.json();
    assert.deepEqual(result, { totalCents: 3750, backend });
    assert.equal(f.commands.length, 1);
    const client = new Client({ name: "polyglot-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL("http://polyglot.invalid/mcp"), {
      fetch: (input, init) => handleMcp(new Request(input, init), f.context),
    }));
    const mcp = await client.callTool({ name: "calculate", arguments: input });
    assert.notEqual(mcp.isError, true); assert.deepEqual(mcp.structuredContent, result);
    assert.deepEqual(f.commands[0], f.commands[1]);
    assert.equal(f.commands[0].cwd, f.context.pinory.data.default);
    if (backend === "python") assert.deepEqual(f.commands[0].environment, { language: "python", version: "3.12" });
    else assert.match(f.commands[0].executable, /worker-.*(?:\.exe)?$/);
    assert.equal((await fetch(f.url)).status, 405);
    const badHttp = await fetch(f.url, { method: "POST", body: JSON.stringify({ ...input, unrelated: true }) });
    assert.equal(badHttp.status, 400);
    assert.equal((await client.callTool({ name: "calculate", arguments: { quantity: -1, unitPriceCents: 1 } })).isError, true);
    assert.equal(f.commands.length, 2, "Invalid requests must not launch a business command");
  });
}

test("polyglot example: actual UI calculates over HTTP when MCP is unavailable", async t => {
  const f = await fixture(t);
  const bundle = await build({ entryPoints: [join(packageDir, "ui/client.mjs")], bundle: true, write: false,
    format: "esm", platform: "browser", plugins: [{ name: "mock-ui-bridge", setup(build) {
      build.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({ path: "bridge", namespace: "mock" }));
      build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: `export class App {
        async connect() {}
        getHostContext() { return { pinory: { httpBaseUrl: globalThis.httpBaseUrl } }; }
        async callServerTool() { globalThis.mcpCalls++; throw Error('MCP unavailable'); }
        async close() {}
      }` }));
    } }] });
  const form = { elements: { quantity: { value: "2" }, price: { value: "1250" } } };
  const output = { textContent: "" }, button = { disabled: false };
  const scope = vm.createContext({ URL, fetch, httpBaseUrl: new URL("/", f.url).href, mcpCalls: 0,
    document: { querySelector: selector => ({ form, output, button })[selector] }, window: { addEventListener() {} } });
  await vm.runInContext(`(async () => { ${bundle.outputFiles[0].text}\n })()`, scope);
  await form.onsubmit({ preventDefault() {} });
  assert.equal(output.textContent, "2500 分 · python");
  assert.equal(button.disabled, false); assert.equal(scope.mcpCalls, 0); assert.equal(f.commands.length, 1);
});
