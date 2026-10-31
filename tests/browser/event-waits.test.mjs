import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-event-waits-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { BrowserManager } = await import(`../../resources/apps/pinory-browser/lib/browser-manager.mjs?event-waits=${Date.now()}`);

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("download wait binds the newest matching guid and verifies the file", async () => {
  const manager = new BrowserManager();
  const downloadDir = join(root, "downloads");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(downloadDir, { recursive: true });
  writeFileSync(join(downloadDir, "report.csv"), "ok");
  manager.sessions.set("download", {
    session: "download",
    downloadDir,
    events: [
      { id: 1, type: "download_started", guid: "old", suggestedFilename: "old.csv" },
      { id: 2, type: "download_progress", guid: "old", state: "completed" },
      { id: 3, type: "download_started", guid: "new", suggestedFilename: "report.csv" },
      { id: 4, type: "download_progress", guid: "new", state: "completed", receivedBytes: 2, totalBytes: 2 }
    ]
  });
  try {
    const result = await manager.waitForDownload("download", { fileName: "report.csv", timeoutMs: 500 });
    assert.equal(result.guid, "new");
    assert.equal(result.fileName, "report.csv");
    assert.equal(result.receivedBytes, 2);
  } finally {
    manager.sessions.delete("download");
  }
});

test("popup wait selects only a target observed through target_created", async () => {
  const targets = [
    { id: "main", type: "page", title: "Main", url: "https://allowed.example/main", webSocketDebuggerUrl: "ws://127.0.0.1/main" },
    { id: "existing", type: "page", title: "Result", url: "https://allowed.example/old-result", webSocketDebuggerUrl: "ws://127.0.0.1/existing" },
    { id: "new-popup", type: "page", title: "Result", url: "https://allowed.example/result/new", webSocketDebuggerUrl: "ws://127.0.0.1/new-popup" }
  ];
  const server = createServer((request, response) => {
    if (request.url === "/json/list") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(targets));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const manager = new BrowserManager();
  manager.sessions.set("popup", {
    session: "popup",
    cdpUrl: `http://127.0.0.1:${address.port}`,
    target: targets[0],
    ownedTargets: new Set(["main", "existing", "new-popup"]),
    policyAccount: { id: "allowed", allowedDomains: ["allowed.example"] },
    events: [{ id: 1, type: "target_created", targetId: "new-popup" }]
  });
  try {
    const result = await manager.waitForPopup("popup", { urlContains: "/result", titleContains: "Result", switchTo: false, timeoutMs: 500 });
    assert.equal(result.id, "new-popup");
    assert.equal(result.switched, false);
  } finally {
    manager.sessions.delete("popup");
    server.close();
  }
});
