import assert from 'node:assert/strict';
import { Worker, MessageChannel } from 'node:worker_threads';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WorkerRpc } from '../../app/core/security/worker-rpc.ts';
import { createMessagePortStreams } from '../../app/core/security/worker-message-transport.ts';
import { verificationReport } from './context.mjs';

const root = mkdtempSync(join(tmpdir(), 'pinory-worker-load-'));
const rows = [];
writeFileSync(join(root, 'entry.mjs'), `let active=false;
  export async function start({pinory}){active=true;await pinory.extensions.notifyDataChanged();}
  export function stop(){active=false;}
  export async function read({context}){await context.pinory.extensions.notifyDataChanged();return {active, project:context.projectDir, data:context.pinory.data.project};}`);
async function instance(entry) {
  const channel = new MessageChannel(), calls = [];
  const worker = new Worker(resolve(entry), {
    workerData: { transport: 'message', port: channel.port2 }, transferList: [channel.port2], stdout: true, stderr: true,
    execArgv: ['--experimental-strip-types', '--import', new URL('../fixtures/worker-load-probe.mjs', import.meta.url).href],
    env: { ...process.env, PINORY_RUNNER_MANAGED: '1' }
  });
  const streams = createMessagePortStreams(channel.port1);
  const rpc = new WorkerRpc(streams.input, streams.output, async (method, {value}) => { calls.push({method, value}); });
  worker.on('error', error => rpc.close(error)); worker.on('exit', () => rpc.close());
  const inspect = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Worker inspection timeout')), 15000);
    worker.once('message', result => { clearTimeout(timer); resolve(result); }); worker.postMessage('inspect-loading');
  });
  return { rpc, calls, inspect, async close() { await worker.terminate(); rpc.close(); } };
}
try {
  for (const [layout, entry] of [['source', 'app/core/security/worker-entry.ts'], ['compiled', 'build/server/security-worker.mjs']]) {
    const network = await instance(entry);
    try {
      await assert.rejects(network.rpc.call('loading.ready'), /unavailable/);
      const boot = await network.inspect();
      assert.equal(boot.listeners, 0);
      assert.equal(boot.modules.some(url => /node_modules.*(?:typebox|modelcontextprotocol|zod)/.test(url)), false, JSON.stringify(boot));
      await network.rpc.call('network.init', { config: { transport: 'streamable-http', protocolVersion: '2026-07-28', url: 'http://127.0.0.1:1/mcp' } });
      const initialized = await network.inspect();
      assert.equal(initialized.listeners, 0);
      assert.equal(initialized.modules.some(url => /extension-worker-api|extension-module-runtime|node_modules.*typebox/.test(url)), false);
      assert.ok(initialized.modules.some(url => /node_modules.*modelcontextprotocol/.test(url)));
      rows.push({ layout, role: 'network', boot, initialized });
    } finally { await network.close(); }
    for (const kind of ['app', 'plugin']) {
      const extension = await instance(entry);
      try {
        const value = { projectDir: root, pluginPath: root, pluginId: 'fixture', extensionKind: kind, localModule: true, moduleRuntime: true,
          data: { project: root, default: root }, resource: { kind, manifest: { id: 'fixture' } }, config: { effective: {} } };
        await extension.rpc.call('extension.init', value);
        const context = { projectDir: root, sessionId: kind + '-session' };
        await extension.rpc.call('extension.service.start', { id: 'service', serviceId: 'test', entry: 'entry.mjs', startName: 'start', stopName: 'stop', context });
        const background = await extension.inspect();
        assert.equal(background.listeners, 0, 'pure services do not open HTTP');
        assert.equal(background.modules.some(url => /node_modules.*(?:typebox|modelcontextprotocol|zod)/.test(url)), false);
        assert.equal(extension.calls.find(call => call.method === 'extensions.notifyDataChanged')?.value.callId, 'service', 'service identity survives split modules');
        extension.calls.length = 0;
        await extension.rpc.call('extension.prepare', { id: 'request', operation: { mode: 'json', entry: 'entry.mjs', handler: 'read', context } });
        const response = await extension.rpc.call('extension.request', { id: 'request', input: { method: 'POST', headers: [] } });
        assert.equal(response.status, 200);
        let text = '';
        for (;;) { const chunk = await extension.rpc.call('extension.response.pull', { id: 'request' }); if (chunk.done) break; text += Buffer.from(chunk.data, 'base64').toString(); }
        assert.deepEqual(JSON.parse(text).result, { active: true, project: root, data: root });
        assert.equal(extension.calls.find(call => call.method === 'extensions.notifyDataChanged')?.value.callId, 'request', 'request identity survives split modules');
        const requested = await extension.inspect(); assert.equal(requested.listeners, 1);
        await extension.rpc.call('extension.stop');
        assert.equal((await extension.inspect()).listeners, 0);
        rows.push({ layout, role: kind, background, requested });
      } finally { await extension.close(); }
    }
  }
  const report = { passed: true, rows };
  const option = process.argv.indexOf('--output');
  writeFileSync(option < 0 ? verificationReport('worker-loading.json') : resolve(process.argv[option + 1]), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(rows.map(row => ({ layout: row.layout, role: row.role, bootModules: row.boot?.modules.length, backgroundModules: row.background?.modules.length, initializedModules: row.initialized?.modules.length, serviceListeners: row.background?.listeners, requestListeners: row.requested?.listeners }))));
} finally { rmSync(root, { recursive: true, force: true }); }
