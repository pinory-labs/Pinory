import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";
import { build } from "esbuild";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { handleHttp } from "../../docs/public/examples/polyglot-app/http.mjs";
import { handleMcp } from "../../docs/public/examples/polyglot-app/runtime.mjs";

const packageDir = fileURLToPath(new URL("../../docs/public/examples/polyglot-app/", import.meta.url));
async function fixture(t, backend = "python") {
  const commands = [];
  const directory = await mkdtemp(join(tmpdir(), "polyglot-example-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let lock = Promise.resolve();
  const context = { projectDir: packageDir, packageDir, extensionId: "pinory-polyglot-example", pinory: {
    data: { default: directory },
    locks: {
      async acquire() { const previous = lock; let release; lock = new Promise(done => { release = done; }); await previous; return { release }; },
      async release(lease) { lease.release(); },
    },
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
    assert.equal(result.totalCents, 3750); assert.equal(result.backend, backend);
    assert.equal(result.quantity, 3); assert.equal(result.unitPriceCents, 1250);
    assert.ok(result.id && result.completedAt);
    assert.equal(f.commands.length, 1);
    const client = new Client({ name: "polyglot-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL("http://polyglot.invalid/mcp"), {
      fetch: (input, init) => handleMcp(new Request(input, init), f.context),
    }));
    const mcp = await client.callTool({ name: "calculate", arguments: input });
    assert.notEqual(mcp.isError, true);
    assert.equal(mcp.structuredContent.totalCents, result.totalCents);
    assert.equal(mcp.structuredContent.backend, backend);
    const history = await (await fetch(f.url, { method: "POST", body: JSON.stringify({ action: "read" }) })).json();
    assert.equal(history.result.results.length, 2, "HTTP and Agent calls persist in the same project history");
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
  const button = { disabled: false }, queue = {}, refresh = {}, jobs = {};
  const form = { elements: { quantity: { value: "2" }, price: { value: "1250" } },
    reportValidity: () => true, querySelectorAll: () => [button, queue] };
  const output = { textContent: "" }, history = { children: [], replaceChildren(...children) { this.children = children; } };
  const scope = vm.createContext({ URL, fetch, httpBaseUrl: new URL("/", f.url).href, mcpCalls: 0,
    document: { querySelector: selector => ({ form, output, button, ul: history, "#queue": queue, "#refresh": refresh, "#jobs": jobs })[selector],
      createElement: () => ({ textContent: "" }) }, window: { addEventListener() {} } });
  await vm.runInContext(`(async () => { ${bundle.outputFiles[0].text}\n })()`, scope);
  assert.equal(output.textContent, "可以计算");
  form.onsubmit({ preventDefault() {} });
  await new Promise((done, reject) => {
    const deadline = Date.now() + 3000;
    const poll = () => button.disabled ? Date.now() >= deadline ? reject(Error("UI calculation did not complete")) : setTimeout(poll, 5) : done();
    poll();
  });
  assert.equal(output.textContent, "2500 分 · python");
  assert.equal(history.children[0].textContent, "2500 分 · python");
  assert.equal(button.disabled, false); assert.equal(scope.mcpCalls, 0); assert.equal(f.commands.length, 1);
});
