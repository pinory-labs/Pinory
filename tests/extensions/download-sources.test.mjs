import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactSources, downloadPolicy, resetSourceRankings } from "../../resources/extension-runtime/download-sources.mjs";
import { fetchRuntimeArchive } from "../../resources/extension-runtime/runtime-archive.mjs";
import { installPythonWheels, planInstall, wheelBatches } from "../../resources/extension-runtime/dependency-install.mjs";

test("wheel planning accounts for temporary downloads without counting bundled files as reclaimable", () => {
  const local = { expanded: 30, reclaim: 0 }, large = { expanded: 60, reclaim: 45 }, small = { expanded: 25, reclaim: 10 };
  const all = [local, large, small];
  assert.deepEqual(wheelBatches(all, 1000), [all]);
  assert.deepEqual(wheelBatches(all, 80), [[large], [small, local]]);
  assert.throws(() => wheelBatches(all, 51), { code: "ENOSPC", missingBytes: 9 });
  assert.throws(() => wheelBatches([local], 20), { code: "ENOSPC", missingBytes: 10 });
});

test("low-space batches keep all hashes and release only verified downloads after pip succeeds", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-wheel-batches-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = join(root, "bundled.whl"), downloaded = join(root, "downloaded.whl");
  await writeFile(local, "local"); await writeFile(downloaded, "download");
  const hashes = ["a".repeat(64), "b".repeat(64)];
  const options = { cacheRoot: root, lock: join(root, "original.lock"), requirements: [
    { name: "bundled", version: "1", hashes, files: [local] },
    { name: "downloaded", version: "2", hashes, files: [downloaded], downloaded }
  ] };
  const { statfs } = await import("node:fs/promises");
  const { bsize, bavail } = await statfs(root);
  const size = Math.floor(bsize * bavail * 0.7);
  const inputs = [];
  await installPythonWheels({ ...options, run: async () => ({ code: 0, stdout: JSON.stringify([[size, 1], [size, size]]) }),
    install: async input => {
      inputs.push(await readFile(input, "utf8"));
      if (inputs.length === 1) assert.equal(await readFile(downloaded, "utf8"), "download");
      else await assert.rejects(readFile(downloaded), { code: "ENOENT" });
      return { code: 0 };
    } });
  assert.deepEqual(inputs, ["downloaded==2", "bundled==1"].map(line => `${line} --hash=sha256:${hashes[0]} --hash=sha256:${hashes[1]}\n`));
  assert.equal(await readFile(local, "utf8"), "local");
});

const mirror = { protocol:"npm", base:"https://mirror.invalid/npm/" };
const fixed = { mode:"fixed", source:"mirror" };
const automatic = { mode:"auto", sources:["mirror","npm-origin"] };
const policy = downloadPolicy({catalog:{mirror},packages:{npm:fixed}});
test("default mirrors are host-owned, protocol-specific, and keep the official source", () => {
  const config = downloadPolicy();
  for (const [section, group, mirror] of [["packages","pypi","pypi-tuna"],["packages","npm","npm-huawei"],
    ["runtime","node","node-tuna"],["runtime","node","node-ustc"],["runtime","rust","rust-ustc"]]) {
    const {mode, sources} = config[section][group];
    assert.equal(mode, "auto");
    assert.ok(sources.includes(`${group}-origin`) && sources.includes(mirror));
    assert.equal(config.catalog[mirror].protocol, group);
    assert.throws(() => downloadPolicy({catalog:{[mirror]:{protocol:group,base:"https://example.org/"}}}), /Reserved/);
  }
});
async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(),"pinory-source-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test("only compatible source IDs and clean HTTPS directory URLs can be saved", () => {
  assert.deepEqual(policy.runtime, downloadPolicy().runtime);
  for (const base of ["http://mirror.invalid/", "https://x:y@mirror.invalid/", "https://mirror.invalid/?token=x", "https://mirror.invalid"]) {
    assert.throws(()=>downloadPolicy({catalog:{mirror:{...mirror,base}}}), /base/);
  }
  for (const ids of [[],["missing"],["node-origin"],["npm-origin","npm-origin"]]) {
    assert.throws(()=>downloadPolicy({packages:{npm:{mode:"auto",sources:ids}}}), /packages.npm/);
  }
  assert.throws(()=>downloadPolicy({packages:{npm:{...fixed,command:"x"}}}),/command/);
});

test("automatic probes rank real files once; fixed selection and unsynced policy never probe", async () => {
  resetSourceRankings();
  let calls = 0;
  const sample = "example/-/example-1.0.0.tgz";
  const fetch = async (url,options)=>{
    calls++;
    assert.equal(options.redirect,"error");
    assert.ok(url.endsWith(sample));
    assert.equal(options.headers.Range,"bytes=0-32767");
    return url.startsWith(mirror.base) ? new Response("missing",{status:404}) : new Response("ok");
  };
  const auto = downloadPolicy({catalog:{mirror},packages:{npm:automatic}});
  assert.deepEqual((await artifactSources(auto,"packages","npm",sample,fetch)).map(source=>source.id),["npm-origin"]);
  await artifactSources(auto,"packages","npm","another",fetch);
  assert.equal((await artifactSources(policy,"packages","npm",sample,fetch))[0].id,"mirror");
  await assert.rejects(artifactSources(null,"packages","npm",sample,fetch),/not synced/);
  assert.equal(calls,2);
});

test("offline missing files fail locally; fixed npm ignores resolved URLs and rejects incorrect digests", async t => {
  const packageRoot = await sandbox(t);
  const pkg = { dependencies: { "fixture":"1.0.0" } };
  const digest = createHash("sha512").update("ok").digest();
  const lockBytes = Buffer.from(JSON.stringify({lockfileVersion:3,packages:{"":pkg,"node_modules/fixture":{
    version:"1.0.0",integrity:"sha512-"+digest.toString("base64"),resolved:"https://other.invalid/bad.tgz"
  }}}));
  await writeFile(join(packageRoot,"package.json"),JSON.stringify(pkg));
  const args = { packageRoot, language:"node", lockBytes, verify:true, policy };
  await assert.rejects(planInstall({...args,offline:true}),/missing dependencies: fixture/);
  const installer = await planInstall(args);
  let calls = 0;
  await assert.rejects(installer.download(packageRoot,async (url,options)=>{
    calls++;
    assert.equal(url, mirror.base+"fixture/-/fixture-1.0.0.tgz");
    assert.equal(options.redirect,"error");
    return new Response("wrong");
  }),/hash mismatch/);
  assert.equal(calls,1);
  assert.deepEqual(await readdir(packageRoot),["package.json"]);
  const events = [];
  await installer.download(packageRoot,async()=>new Response(new ReadableStream({ start(stream) {
    stream.enqueue(Buffer.from("o")); stream.enqueue(Buffer.from("k")); stream.close();
  } }), { headers: { "content-length": "2" } }), event => events.push(event));
  assert.deepEqual(events, [
    {stage:"packages",completed:0,total:1,received:0},
    {stage:"packages",completed:0,total:1,received:0,totalBytes:2},
    {stage:"packages",completed:0,total:1,received:1,totalBytes:2},
    {stage:"packages",completed:0,total:1,received:2,totalBytes:2},
    {stage:"packages",completed:1,total:1,received:2,totalBytes:2}
  ]);
  assert.equal(await readFile(join(packageRoot,digest.toString("hex")+".tgz"),"utf8"),"ok");
});

test("dependency mirror retry discards unverified bytes and does not guess a compressed length", async t => {
  resetSourceRankings();
  const packageRoot = await sandbox(t);
  const pkg = { dependencies: { fixture: "1.0.0" } };
  const digest = createHash("sha512").update("ok").digest("base64");
  const lockBytes = Buffer.from(JSON.stringify({ lockfileVersion: 3, packages: { "": pkg, "node_modules/fixture": {
    version: "1.0.0", integrity: "sha512-" + digest, resolved: "https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz"
  } } }));
  await writeFile(join(packageRoot, "package.json"), JSON.stringify(pkg));
  const plan = await planInstall({ packageRoot, language: "node", lockBytes, verify: true,
    policy: downloadPolicy({ catalog: { mirror }, packages: { npm: automatic } }) });
  const events = [];
  let attempts = 0;
  await plan.download(packageRoot, async (_url, init) => {
    if (init.headers?.Range) return new Response("sample");
    return ++attempts === 1 ? new Response("wrong", { headers: { "content-length": "5" } })
      : new Response("ok", { headers: { "content-length": "99", "content-encoding": "gzip" } });
  }, event => events.push(event));
  assert.equal(attempts, 2);
  assert.ok(events.some(event => event.received === 2 && event.completed === 0 && event.totalBytes === undefined));
  assert.deepEqual(events.at(-1), { stage: "packages", completed: 1, total: 1, received: 2, totalBytes: 2 });
});

test("runtime auto mode retries the same artifact with its original checksum", async t => {
  resetSourceRankings();
  const archive = join(await sandbox(t),"node.zip");
  const policy = downloadPolicy({ catalog:{backup:{protocol:"node",base:"https://backup.invalid/"}},
    runtime:{node:{mode:"auto",sources:["node-origin","backup"]}} });
  const requests = [];
  const asset = { url:"https://nodejs.org/dist/v22.0.0/node.zip",sha256:createHash("sha256").update("good").digest("hex") };
  const progress = [];
  await fetchRuntimeArchive(asset,archive,"node",async (url,options)=>{
    if (options.headers?.Range) return new Response(url===asset.url?"sample":"",{status:url===asset.url?200:416});
    requests.push(url);
    return new Response(url===asset.url?"corrupt":"good",{headers:{"content-length":url===asset.url?"7":"4"}});
  },policy, event => progress.push(event));
  assert.deepEqual(progress, [{received:7,total:7},{received:4,total:4},{received:4,total:4,verified:true}]);
  assert.deepEqual(requests,[asset.url,"https://backup.invalid/v22.0.0/node.zip"]);
  assert.equal(await readFile(archive,"utf8"),"good");
});

test("a locked wheel mismatch stops pending requests and reports the failing package, not the URL", {timeout:5000}, async t => {
  const root = await sandbox(t);
  const policy = downloadPolicy({packages:{pypi:{mode:"fixed",source:"pypi-tuna"}}});
  const digest = createHash("sha256").update("finished").digest("hex");
  const lockBytes = Buffer.from(["slow","late","demo"].map(name => `${name}==1 --hash=sha256:${digest}`).join("\n"));
  const plan = await planInstall({packageRoot:root,language:"python",runtime:{version:"3.12.10"},platform:"win32",arch:"x64",lockBytes,policy});
  const updates = [];
  let cancelled = false, transferStarted;
  const inFlight = new Promise(resolve => { transferStarted = resolve; });
  await assert.rejects(plan.download(root,async (url,init) => {
    if (url.endsWith("/slow/")) return new Promise((_,reject) => {
      init.signal.addEventListener("abort",()=>{cancelled=true; reject(init.signal.reason);},{once:true});
    });
    if (url.endsWith("/late/")) return Response.json({files:[{filename:"late-1-py3-none-any.whl",url:"/late.whl",hashes:{sha256:digest}}]});
    if (url.endsWith("/late.whl")) return new Promise(resolve => {
      // The last chunk is already in flight when the batch fails.
      init.signal.addEventListener("abort",()=>resolve(new Response("finished")),{once:true});
      transferStarted();
    });
    await inFlight;
    return Response.json({files:[{filename:"demo-1-cp312-cp312-win_amd64.whl",url:"/archive.whl",hashes:{sha256:"b".repeat(64)}}]});
  }, event => updates.push(event)),/SHA-256 differs/);
  assert.ok(cancelled);
  assert.deepEqual(updates.at(-1),{stage:"lock-mismatch",name:"demo==1"});
  assert.deepEqual(await readdir(root),["late-1-py3-none-any.whl"]);
});

test("export resolves Python ABI and OS from the delivery target; a pinned source cannot redirect a wheel to another host", async t => {
  const root = await sandbox(t);
  const hash = createHash("sha256").update("locked").digest("hex");
  const policy = downloadPolicy({packages:{pypi:{mode:"fixed",source:"pypi-tuna"}}});
  const args = { packageRoot:root, language:"python", runtime:{version:"3.12.15"}, platform:"linux", arch:"arm64",
    lockBytes:Buffer.from(`demo==1 --hash=sha256:${hash}`), policy };
  const plan = await planInstall(args);
  const name = "demo-1-cp312-cp312-manylinux_2_17_aarch64.whl";
  const files = [name.replace("cp312-cp312","cp312-cp311"),name.replace("aarch64","x86_64"),name]
    .map(filename=>({filename,url:"/files/"+filename,hashes:{sha256:hash}}));
  await assert.rejects(plan.download(root, async () => Response.json({files:files.map(f=>({...f,url:"https://other.invalid/file"}))})),/No locked wheel/);
  const calls = [];
  await plan.download(root, async (url,init) => {
    assert.equal(init.redirect,"error");
    calls.push(url);
    return url.endsWith("/") ? Response.json({files}) : new Response("locked");
  });
  assert.deepEqual(calls,["https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple/demo/","https://mirrors.tuna.tsinghua.edu.cn/files/"+name]);
  assert.deepEqual(await readdir(root),[name]);
});
