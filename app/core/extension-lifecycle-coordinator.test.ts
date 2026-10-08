import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaceManagedResource, setExtensionLifecycleCoordinator } from "./extension-lifecycle-coordinator.ts";

test("App and plugin resource replacement share validation, lifecycle and rollback", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-extension-replace-"));
  const events: string[] = [];
  let failRefresh = false;
  setExtensionLifecycleCoordinator({
    stop: async item => { events.push(`stop:${item.extensionKind}`); },
    refresh: async item => { events.push(`refresh:${item.extensionKind}`); if (failRefresh) throw new Error("refresh failed"); },
    restore: async item => { events.push(`restore:${item.extensionKind}`); }
  });
  try {
    for (const kind of ["plugin", "app"] as const) {
      const install = (version: number, dataScopes = ["project"]) => replaceManagedResource({ projectDir, kind, scope: "project", resourceId: "sample", overwrite: true,
        writeStage(stagePath) {
          mkdirSync(stagePath, { recursive: true });
          writeFileSync(join(stagePath, `${kind}.json`), JSON.stringify({ id: "sample", version: String(version), dataScopes,
            ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp" } } }, apps: [{ id: "main", label: "Sample", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://fixture/main.html" }] } : {}) }));
          writeFileSync(join(stagePath, "ui.html"), "<html></html>");
        } });
      const installed = await install(1);
      assert.ok(existsSync(installed.targetPath));
      const eventsBeforeValidation = events.length;
      await assert.rejects(install(2, ["global"]), /data scope/);
      assert.equal(events.length, eventsBeforeValidation);
      failRefresh = true;
      await assert.rejects(install(2), /refresh failed/);
      failRefresh = false;
      assert.equal(JSON.parse(readFileSync(join(installed.targetPath, `${kind}.json`), "utf8")).version, "1");
      assert.ok(events.includes(`stop:${kind}`));
      assert.ok(events.includes(`refresh:${kind}`));
      assert.ok(events.includes(`restore:${kind}`));
    }
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});
