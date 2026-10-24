import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, queueInbound, registerChannelInbox, runChannelInbound, startPiChannelsProject } from "../../resources/extensions/pi-channels/index.ts";

test("channel acknowledgement waits for durable inbox registration, cancellation preserves unclaimed work, and logout retires old bindings", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-channel-bg-")), data = join(root, "data"); mkdirSync(data);
  const previous = globalThis.__pinoryExtensionHostApi;
  const plans: any[] = [], released: any[] = []; let fail = true, claimed = 0, started = 0;
  const host: any = { data: { default: data }, extensions: {
    readConfigState: () => ({ system: {}, global: {}, project: {}, effective: {} })
  }, channel: {
    dataDir: (_cwd: string, _plugin: string, channel: string) => join(data, channel),
    claimMessage: () => { claimed++; return true; }, appendRun: () => {}, unregisterNotifyHandler: () => {}, shutdownReplyWorkers: () => {}
  }, background: {
    schedule: async (plan: any) => { assert.ok(existsSync(join(data,"inbox",`${plan.payload.id}.json`))); if (fail) throw Error("registry unavailable");plans.push(plan); },
    unbindAccount: async (binding: any) => { released.push(binding); }, startService: async () => { started++; }, stopServices: async () => {}
  }};
  globalThis.__pinoryExtensionHostApi = { get: () => host };
  const account = { namespace: "wechat:example.invalid", accountId: "account", projectDir: root, generation: 1 };
  const request: any = { body: {}, context: {projectDir:root,pinory:host} };
  try {
    mkdirSync(join(data,"wechat"));writeFileSync(join(data,"wechat/account.json"),JSON.stringify({accountId:"account",rawAccountId:"account",baseUrl:"https://example.invalid"}));
    await assert.rejects(queueInbound(root,{channel:"wechat",messageKey:"first",account,message:{message_type:2}}),/registry unavailable/);
    const [file] = readdirSync(join(data,"inbox")); assert.ok(file);
    fail=false;await registerChannelInbox(request);assert.equal(plans.length,1);assert.deepEqual(plans[0].account,account);
    const run={...request,body:{payload:plans[0].payload},signal:AbortSignal.abort()};
    await assert.rejects(runChannelInbound(run));assert.equal(claimed,0);assert.ok(existsSync(join(data,"inbox",file!)));
    await runChannelInbound({...run,signal:new AbortController().signal});assert.equal(claimed,1);assert.equal(existsSync(join(data,"inbox",file!)),false);
    await queueInbound(root,{channel:"wechat",messageKey:"old",account:{...account,accountId:"removed"},message:{}});
    await registerChannelInbox(request);assert.equal(readdirSync(join(data,"inbox/rejected")).length,1);
    rmSync(join(data,"wechat/account.json"));writeFileSync(join(data,"receiver-bindings.json"),JSON.stringify([account]));
    assert.deepEqual(await startPiChannelsProject({cwd:root}),{idle:true});assert.equal(started,0);assert.deepEqual(released,[account]);
    assert.deepEqual(JSON.parse(readFileSync(join(data,"receiver-bindings.json"),"utf8")),[]);
  } finally { globalThis.__pinoryExtensionHostApi=previous;rmSync(root,{recursive:true,force:true}); }
});

test("channel settings use host layers and never mix account credentials across them", () => {
  const previous = globalThis.__pinoryExtensionHostApi;
  const state = {
    system: {}, global: { feishu: { appId: "global-id", appSecret: "global-secret", baseUrl: "https://example.invalid" } },
    project: { feishu: { appId: "project-id" } },
    effective: { wechat: { autoStart: false }, feishu: { appId: "project-id", appSecret: "global-secret", baseUrl: "https://example.invalid", replyPrefix: "inherited" } }
  };
  globalThis.__pinoryExtensionHostApi = { get: () => ({ extensions: { readConfigState: () => state } }) } as any;
  try {
    const first = loadConfig("/project");
    assert.equal(first.wechat.autoStart, false);
    assert.equal(first.feishu.appId, "project-id");
    assert.equal(first.feishu.appSecret, "");
    assert.notEqual(first.feishu.baseUrl, "https://example.invalid");
    assert.equal(first.feishu.replyPrefix, "inherited");
    state.project.feishu = {} as any;
    const second = loadConfig("/project");
    assert.equal(second.feishu.appId, "global-id");
    assert.equal(second.feishu.appSecret, "global-secret");
  } finally { globalThis.__pinoryExtensionHostApi = previous; }
});
