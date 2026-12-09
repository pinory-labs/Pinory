import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { archiveHistoricalToolText } from "./context-pruning-artifacts.ts";
import { resultDay, resultRetention } from "./project-temp-layout.ts";
import { pruneProjectResults } from "./project-temp-results.ts";
import { projectPiCategory } from "./project-pi-layout.ts";
import { updateFileAssociations, readFileAssociations } from "./apps/file-associations.ts";
import { pathKey } from "./path-utils.ts";

test("idle project maintenance expires completed and interrupted outputs independently without deleting unknown or business files", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-result-ttl-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = Date.now(), mcp = `mcp-result-${randomUUID()}.json`, tool = `tool-result-${"a".repeat(64)}.txt`;
  const local = (area: string, name: string) => `.pi/tmp/${area}/${name}`;
  const expired = [local("mcp-results", mcp), local("tool-results", tool)];
  const abandoned = [local("mcp-results", `.${mcp}.135.tmp`), local("tool-results", `${tool}.${randomUUID()}.tmp`)];
  const kept = [local("mcp-results",`mcp-result-${randomUUID()}.json`), local("tool-results", `${tool}.${randomUUID()}.tmp`),
    local("mcp-results","mcp-result-keep.json"), local("tool-results","user.txt"), local("tool-results/nested",tool),
    ".pi/tmp/portrait.jpg", "Attachments/photo.jpg", ".pi/agents/default/sessions/session.jsonl"];
  assert.equal(await pruneProjectResults(root), 0);
  await assert.rejects(stat(join(root, ".pi")), {code:"ENOENT"});
  for (const name of [...expired, ...abandoned, ...kept]) {
    const path = join(root,name), age = name === kept[0] ? resultRetention - resultDay : name === kept[1] ? resultDay / 2
      : abandoned.includes(name) ? 2 * resultDay : 9 * resultDay;
    await mkdir(dirname(path), {recursive:true}); await writeFile(path, "intact"); await utimes(path, new Date(now-age), new Date(now-age));
    if (abandoned.includes(name)) assert.equal(projectPiCategory(name.split("/").slice(1),"file"),"other");
  }
  const refreshed = await archiveHistoricalToolText(root,"historical text");
  await utimes(join(root,refreshed),new Date(now-8*resultDay),new Date(now-8*resultDay));
  assert.equal(await archiveHistoricalToolText(root,"historical text"),refreshed);
  assert.equal(await pruneProjectResults(root,{now}),4);
  for (const name of [...expired,...abandoned]) await assert.rejects(stat(join(root,name)),{code:"ENOENT"});
  for (const name of kept) assert.equal(await readFile(join(root,name),"utf8"),"intact");
  assert.equal(await readFile(join(root,refreshed),"utf8"),"historical text");
  assert.equal(await pruneProjectResults(root,{now}),0);
});

test("linked directories and registered child projects cannot be swept as temporary storage", async t => {
  const parent = await mkdtemp(join(tmpdir(),"pinory-result-boundary-"));
  t.after(() => rm(parent,{recursive:true,force:true}));
  const project = join(parent,"project"), tmp = join(project,".pi","tmp"), child = join(tmp,"mcp-results"), other = join(parent,"outside");
  const name = `mcp-result-${randomUUID()}.json`, old = new Date(Date.now()-9*resultDay);
  await mkdir(tmp,{recursive:true}); await mkdir(other); await writeFile(join(other,name),"outside"); await utimes(join(other,name),old,old);
  await symlink(other,child,process.platform==="win32"?"junction":"dir");
  await assert.rejects(pruneProjectResults(project)); assert.equal(await readFile(join(other,name),"utf8"),"outside");
  await rm(child); await mkdir(child); await writeFile(join(child,name),"another project"); await utimes(join(child,name),old,old);
  await pruneProjectResults(project,{registered:new Set([pathKey(child)])});
  assert.equal(await readFile(join(child,name),"utf8"),"another project");
});

test("the real Open With settings writer creates a recognized project configuration", async t => {
  const root = await mkdtemp(join(tmpdir(),"pinory-association-layout-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  updateFileAssociations(root,{".txt":"app:example"});
  assert.equal(readFileAssociations(root)[".txt"],"app:example");
  const { readdir } = await import("node:fs/promises");
  for (const name of await readdir(join(root,".pi"))) assert.equal(projectPiCategory([name],"file"),"other");
});
