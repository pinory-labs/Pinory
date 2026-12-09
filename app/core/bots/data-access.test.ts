import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { botCommittedDataAccessSchema } from "./schema.ts";
import { defaultAgentPreferences } from "../../shared/agents.ts";
import { botDataAccessCatalog, botDataAccessMounts, browseBotProjectDirectories, parseBotDataAccess, validateBotDataAccess } from "./data-access.ts";

test("upgrading data access retains active folders and the vault but does not apply pending additions", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE bots(id TEXT,live_digest TEXT,data_access TEXT);
      CREATE TABLE bot_versions(bot_id TEXT,digest TEXT,manifest TEXT);`);
    const draft = { directories: ["applied", "draft"], extensionData: ["plugin:old", "plugin:future", "plugin:pi-secrets-local"] };
    const manifest = { dataAccess: { directories: ["applied", "revoked"], extensionData: ["plugin:old"] } };
    db.prepare("INSERT INTO bots VALUES ('shared','version',?),('private',NULL,?)").run(JSON.stringify(draft), JSON.stringify(draft));
    db.prepare("INSERT INTO bot_versions VALUES ('shared','version',?)").run(JSON.stringify(manifest));
    db.exec(botCommittedDataAccessSchema);
    const policy = (id: string) => JSON.parse(String(db.prepare("SELECT data_access FROM bots WHERE id=?").get(id)?.data_access));
    assert.deepEqual(policy("shared"), { directories: ["applied"], extensionData: ["plugin:old", "plugin:pi-secrets-local"] });
    assert.deepEqual(policy("private"), draft);
  } finally { db.close(); }
});

test("Bot source folders are enumerated shallowly and mounted by exact read-only paths", async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-bot-data-"));
  try {
    mkdirSync(join(project, "reports", "monthly"), { recursive: true });
    mkdirSync(join(project, "private"), { recursive: true });
    writeFileSync(join(project, "reports", "monthly", "template.csv"), "period,total\n");
    const agent = { ...defaultAgentPreferences("Report", ""), id: "report", projectId: "project",
      isDefault: false, instructions: "", extensions: { mode: "select" as const, extensionIds: [] } };
    const catalog = await botDataAccessCatalog(project, agent, { directories: ["reports"], extensionData: [] });
    assert.deepEqual(catalog.policy, { directories: ["reports"], extensionData: [] });
    assert.deepEqual(catalog.folders.map(folder => folder.path), ["private", "reports"]);

    const access = await validateBotDataAccess(project, agent, { directories: ["reports"], extensionData: [] });
    const mounted = botDataAccessMounts(project, access, [], []);
    assert.deepEqual(mounted.directoryViews, [{ path: "reports", target: "/workspace/source/folder-1" }]);
    assert.deepEqual(mounted.mounts, [{ source: join(project, "reports"), target: "/workspace/source/folder-1" }]);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test("Bot data authorization rejects traversal, private metadata, duplicate nesting and linked paths", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-bot-data-"));
  const outside = mkdtempSync(join(tmpdir(), "pinory-bot-data-outside-"));
  try {
    mkdirSync(join(project, "safe"), { recursive: true });
    mkdirSync(join(project, ".pi", "data", "plugin.fixture"), { recursive: true });
    symlinkSync(outside, join(project, "linked"), "junction");
    assert.deepEqual(browseBotProjectDirectories(project, "", "linked").folders, []);
    assert.throws(() => parseBotDataAccess({ directories: ["../private"], extensionData: [] }), /普通文件夹|不能授权/);
    assert.throws(() => parseBotDataAccess({ directories: [".pi"], extensionData: [] }), /不能授权/);
    assert.throws(() => parseBotDataAccess({ directories: ["safe", "safe/child"], extensionData: [] }), /重复包含/);
    assert.throws(() => botDataAccessMounts(project, { directories: ["linked"], extensionData: [] }, [], []), /不经过链接/);
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a folder beyond the listing limit can still be found in its parent", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-bot-data-search-"));
  try {
    mkdirSync(join(project, "reports", "Z-Customer"), { recursive: true });
    for (let i = 0; i < 301; i++) mkdirSync(join(project, "reports", `batch-${i}`));
    const first = browseBotProjectDirectories(project, "reports");
    assert.equal(first.folders.length, 300);
    assert.equal(first.hasMoreFolders, true);
    assert.ok(!first.folders.some(folder => folder.name === "Z-Customer"));
    assert.deepEqual(browseBotProjectDirectories(project, "reports", " customer "), {
      directory: "reports", folders: [{ name: "Z-Customer", path: "reports/Z-Customer" }], hasMoreFolders: false,
    });
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
