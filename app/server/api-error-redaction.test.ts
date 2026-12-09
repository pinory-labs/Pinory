import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const home = mkdtempSync(join(tmpdir(), "pinory-api-errors-"));
mkdirSync(home, { recursive: true });
process.env.PINORY_HOME = home;
const { handleAppApi } = await import("./app-api.ts");
const { handleLaunchMetadata } = await import("./platform-api.ts");
const { closeControlPlane } = await import("../core/control-plane/index.ts");

test("App and platform APIs hide unexpected exception details from clients", async t => {
  const privatePath = "C:\\Pinory\\userdata\\control.sqlite";
  const logged: unknown[][] = [];
  const originalError = console.error;
  console.error = (...values: unknown[]) => { logged.push(values); };
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    void handleAppApi({
      request, response, url,
      findProject: () => { throw new Error(privatePath); },
      readBody: async () => { throw new Error(privatePath); },
    }).then(async handled => {
      if (handled) return;
      if (await handleLaunchMetadata({ request, response, url, findProject: () => undefined })) return;
      response.writeHead(404); response.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    console.error = originalError;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeControlPlane();
    rmSync(home, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const app = await fetch(`${origin}/api/apps/catalog?projectId=test`);
  assert.equal(app.status, 500);
  assert.deepEqual(await app.json(), { error: "服务器内部错误" });

  const platform = await fetch(`${origin}/api/apps/platform`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  assert.equal(platform.status, 500);
  assert.deepEqual(await platform.json(), { error: "服务器内部错误" });

  const launch = await fetch(`${origin}/launch/${"0".repeat(32)}/manifest.webmanifest`);
  assert.equal(launch.status, 404);
  assert.equal(await launch.text(), "Launch unavailable");
  assert.ok(logged.length >= 3);
  assert.ok(logged.some(values => values.some(value => String(value).includes(privatePath))));
});
