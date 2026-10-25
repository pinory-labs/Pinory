import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSystemPrincipal } from "./broker.ts";
import { createJsonlAuditSink, flushSecurityAuditLogs } from "./audit.ts";
import type { SecurityAuditEvent } from "./types.ts";
function event(id: number): SecurityAuditEvent {
  return { id: String(id), at: new Date().toISOString(), type: "evaluated", requestId: "r",
    principal: createSystemPrincipal({ projectId: "a", projectPath: "D:/a", chain: [] }),
    capability: "process.exec", operation: "run", resource: { kind: "command", executable: "node", arguments: ["--api-key=SECRET"] } };
}
test("replacement audit sinks serialize the same file and rotate within a fixed disk budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-audit-")), file = join(dir, "audit.jsonl");
  try {
    const one = createJsonlAuditSink(file, { maxBytes: 2048, archives: 2 }), two = createJsonlAuditSink(file, { maxBytes: 2048, archives: 2 });
    for (let i = 0; i < 30; i++) (i % 2 ? one : two)(event(i));
    await flushSecurityAuditLogs();
    const files = readdirSync(dir); assert.equal(files.length, 3);
    const entries = files.flatMap(name => {
      assert.ok(statSync(join(dir, name)).size <= 2048);
      const text = readFileSync(join(dir, name), "utf8"); assert.equal(text.includes("SECRET"), false);
      return text.trim().split("\n").map(line => JSON.parse(line));
    });
    assert.equal(new Set(entries.map(e => e.id)).size, entries.length);
    assert.ok(entries.some(e => e.id === "29"));
    rmSync(dir, { recursive: true }); one(event(30)); await flushSecurityAuditLogs();
    assert.equal(JSON.parse(readFileSync(file, "utf8")).id, "30");
  } finally { await flushSecurityAuditLogs(); rmSync(dir, { recursive: true, force: true }); }
});
