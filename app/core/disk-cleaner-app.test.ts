import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createNetworkMcpClient } from "./mcp-network-client.ts";
import { handleMcp } from "../../resources/apps/pinory-disk-cleaner/runtime/service.ts";

test("external disk scan updates subscribed App state and exposes findings through bounded pages", async t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-disk-cleaner-"));
  const dataDir = join(projectDir, "app-data"), scanRoot = join(projectDir, "scan");
  mkdirSync(dataDir); mkdirSync(scanRoot);
  for (let index = 0; index < 5; index++) writeFileSync(join(scanRoot, `dump-${index}.dmp`), "x".repeat(index + 1));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));

  const context = { projectDir, packageDir: resolve(import.meta.dirname, "../../resources/apps/pinory-disk-cleaner"), pinory: { data: { project: dataDir } } };
  const connection = await createNetworkMcpClient({ transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://fixture/mcp" }, async (input, init) => {
    return handleMcp(new Request(input, init), context);
  });
  try {
    await connection.connect();
    await connection.listTools();
    const disabled = await connection.callTool({ name: "disk_cleaner.toggle_rule", arguments: { id: "builtin.logs", enabled: false } });
    assert.equal(Array.isArray(disabled.structuredContent), false);
    assert.equal((disabled.structuredContent as { rules: Array<{ id: string; enabled: boolean }> }).rules.find(rule => rule.id === "builtin.logs")?.enabled, false);
    const persistedRules = await connection.callTool({ name: "disk_cleaner.read", arguments: {} });
    assert.equal((persistedRules.structuredContent as { rules: Array<{ id: string; enabled: boolean }> }).rules.find(rule => rule.id === "builtin.logs")?.enabled, false);
    await connection.callTool({ name: "disk_cleaner.toggle_rule", arguments: { id: "builtin.logs", enabled: true } });
    let resolveUpdate!: (notification: { method: string; params?: Record<string, unknown> }) => void;
    const updated = new Promise<{ method: string; params?: Record<string, unknown> }>(resolve => { resolveUpdate = resolve; });
    connection.onNotification!(notification => {
      if (notification.method === "notifications/resources/updated") resolveUpdate(notification);
    });
    const stateUri = "disk-cleaner://project/state";
    const stop = await connection.listen!([stateUri]);
    t.after(() => { void stop(); });

    const scan = await connection.callTool({ name: "disk_cleaner.scan", arguments: { roots: [scanRoot], ruleIds: ["builtin.crash-dumps"] } });
    assert.equal(scan.isError, undefined);
    const summary = scan.structuredContent as Record<string, unknown>;
    assert.equal(summary.totalFindings, 5);
    assert.equal("findings" in summary, false);
    assert.ok(JSON.stringify(scan).length < 3000);
    assert.equal((await updated).params?.uri, stateUri);

    const stateResource = await connection.readResource!({ uri: stateUri });
    const stateText = stateResource.contents[0];
    assert.ok(stateText && "text" in stateText);
    const state = JSON.parse(stateText.text) as { plans: Array<Record<string, unknown>> };
    assert.equal(state.plans[0]?.id, summary.id);
    assert.equal("findings" in state.plans[0]!, false);

    const firstPageResult = await connection.callTool({ name: "disk_cleaner.read", arguments: { planId: summary.id, offset: 0, limit: 2 } });
    const firstPage = firstPageResult.structuredContent as { plan: { findings: unknown[]; nextOffset: number | null } };
    assert.equal(firstPage.plan.findings.length, 2);
    assert.equal(firstPage.plan.nextOffset, 2);
    const secondPageResult = await connection.callTool({ name: "disk_cleaner.read", arguments: { planId: summary.id, offset: firstPage.plan.nextOffset, limit: 2 } });
    const secondPage = secondPageResult.structuredContent as { plan: { findings: unknown[]; nextOffset: number | null } };
    assert.equal(secondPage.plan.findings.length, 2);
    assert.equal(secondPage.plan.nextOffset, 4);
  } finally {
    await connection.close();
  }
});

test("skips protected Windows directories instead of offering their logs for deletion", async t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-disk-cleaner-protected-"));
  const dataDir = join(projectDir, "app-data"), scanRoot = join(projectDir, "scan"), protectedRoot = join(scanRoot, "Windows", "Logs");
  mkdirSync(dataDir); mkdirSync(protectedRoot, { recursive: true });
  writeFileSync(join(protectedRoot, "system.log"), "protected");
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const context = { projectDir, packageDir: resolve(import.meta.dirname, "../../resources/apps/pinory-disk-cleaner"), pinory: { data: { project: dataDir } } };
  const connection = await createNetworkMcpClient({ transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://fixture/mcp" }, async (input, init) => handleMcp(new Request(input, init), context));
  try {
    await connection.connect();
    const scan = await connection.callTool({ name: "disk_cleaner.scan", arguments: { roots: [scanRoot], ruleIds: ["builtin.logs"] } });
    const summary = scan.structuredContent as { totalFindings: number; skipped: number };
    assert.equal(summary.totalFindings, 0);
    assert.ok(summary.skipped > 0);
  } finally { await connection.close(); }
});

test("deduplicates overlapping rules and cleans a whole plan selection beyond the loaded page", async t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-disk-cleaner-overlap-"));
  const dataDir = join(projectDir, "app-data"), scanRoot = join(projectDir, "overlap-target");
  mkdirSync(dataDir); mkdirSync(scanRoot);
  writeFileSync(join(scanRoot, "shared.log"), "shared");
  for (let index = 0; index < 5; index++) writeFileSync(join(scanRoot, `dump-${index}.dmp`), "dump");
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const context = { projectDir, packageDir: resolve(import.meta.dirname, "../../resources/apps/pinory-disk-cleaner"), pinory: { data: { project: dataDir } } };
  const connection = await createNetworkMcpClient({ transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://fixture/mcp" }, async (input, init) => handleMcp(new Request(input, init), context));
  try {
    await connection.connect();
    const firstRule = await connection.callTool({ name: "disk_cleaner.save_rule", arguments: { name: "路径规则 A", description: "A", category: "重叠规则", risk: "safe", condition: { type: "pathContains", patterns: ["overlap-target"] } } });
    const secondRule = await connection.callTool({ name: "disk_cleaner.save_rule", arguments: { name: "路径规则 B", description: "B", category: "重叠规则", risk: "review", condition: { type: "pathContains", patterns: ["overlap-target"] } } });
    const firstId = (firstRule.structuredContent as { id: string }).id, secondId = (secondRule.structuredContent as { id: string }).id;
    const overlap = await connection.callTool({ name: "disk_cleaner.scan", arguments: { roots: [scanRoot], ruleIds: [firstId, secondId] } });
    const overlapSummary = overlap.structuredContent as { id: string; totalFindings: number };
    assert.equal(overlapSummary.totalFindings, 6);
    const overlapPage = await connection.callTool({ name: "disk_cleaner.read", arguments: { planId: overlapSummary.id, offset: 0, limit: 20 } });
    const shared = (overlapPage.structuredContent as { plan: { findings: Array<{ name: string; risk: string; cleanable: boolean; matchedRules: Array<{ id: string }> }> } }).plan.findings.find(item => item.name === "shared.log");
    assert.ok(shared);
    assert.equal(shared.matchedRules.length, 2);
    assert.equal(shared.risk, "review");
    assert.equal(shared.cleanable, true);

    const dataRule = await connection.callTool({ name: "disk_cleaner.save_rule", arguments: { name: "数据风险规则", description: "不可自动删除", category: "数据风险", risk: "data", condition: { type: "pathContains", patterns: ["overlap-target"] } } });
    const dataRuleId = (dataRule.structuredContent as { id: string }).id;
    const unsafe = await connection.callTool({ name: "disk_cleaner.scan", arguments: { roots: [scanRoot], ruleIds: [firstId, dataRuleId] } });
    const unsafeSummary = unsafe.structuredContent as { id: string };
    const unsafePage = await connection.callTool({ name: "disk_cleaner.read", arguments: { planId: unsafeSummary.id, offset: 0, limit: 20 } });
    const unsafeShared = (unsafePage.structuredContent as { plan: { findings: Array<{ name: string; risk: string; cleanable: boolean }> } }).plan.findings.find(item => item.name === "shared.log");
    assert.ok(unsafeShared);
    assert.equal(unsafeShared.risk, "data");
    assert.equal(unsafeShared.cleanable, false);

    const dumps = await connection.callTool({ name: "disk_cleaner.scan", arguments: { roots: [scanRoot], ruleIds: ["builtin.crash-dumps"] } });
    const dumpsSummary = dumps.structuredContent as { id: string; cleanableCount: number };
    assert.equal(dumpsSummary.cleanableCount, 5);
    const progress: unknown[] = [];
    const cleaned = await connection.callTool({ name: "disk_cleaner.clean", arguments: { planId: dumpsSummary.id, selectionMode: "all", confirmation: "确认清理" } }, { onprogress: value => progress.push(value) });
    assert.equal((cleaned.structuredContent as { results: Array<{ status: string }> }).results.filter(item => item.status === "已清理").length, 5);
    assert.ok(progress.length > 0, "clean reports progress through MCP");
    const remaining = await connection.callTool({ name: "disk_cleaner.read", arguments: { planId: dumpsSummary.id, offset: 0, limit: 20 } });
    const cleanedPlan = (remaining.structuredContent as { plan: { remainingFindings: number; cleanedFindings: number; findings: Array<{ status?: string }> } }).plan;
    assert.equal(cleanedPlan.remainingFindings, 0);
    assert.equal(cleanedPlan.cleanedFindings, 5);
    assert.ok(cleanedPlan.findings.every(item => item.status === "已清理"));
  } finally {
    await connection.close();
  }
});

