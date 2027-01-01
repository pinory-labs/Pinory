import { mkdir, lstat, chown, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { WorkerRpc } from '../security/worker-rpc.ts';
import { LinuxFileProtocols, validateSource, type ProtocolSource, type ProtocolCredential, type NativeSourceLease } from './file-protocol.ts';
import { nativeSourceOwnerPath } from './native-source-view.ts';
import { MountedFileOperations } from './mounted-file-operations.ts';
import { ProtocolDownloads } from './protocol-downloads.ts';

const run = promisify(execFile);
const command = async (name: string, args: string[]) => { await run(name, args, { timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 8192 }); };
const [mode] = process.argv.slice(2);

if (mode === 'serve') {
  const files=new MountedFileOperations();
  const leases = new Map<string, { lease: NativeSourceLease; source: ProtocolSource }>();
  const pending = new Map<string, Promise<void>>(), retiring = new Set<string>();
  const operations=new Map<string,Set<{controller:AbortController;task:Promise<unknown>}>>();
  const protocols = new LinuxFileProtocols({ root: '/tmp/pinory-protocol-manager-' + process.pid, allowInsecure: true, allowOther: true });
  const downloads = new ProtocolDownloads(protocols);
  let rpc: WorkerRpc;
  async function release(owner: string) {
    const root = nativeSourceOwnerPath(owner);
    retiring.add(owner);
    await downloads.release(owner);
    for(const operation of operations.get(owner)??[])operation.controller.abort(new Error('Execution owner is stopping'));
    await Promise.allSettled([...(operations.get(owner)??[])].map(operation=>operation.task));
    await files.release(owner);
    await Promise.allSettled([...pending].filter(([key]) => key.startsWith(owner + ':')).map(([, task]) => task));
    const results = await Promise.allSettled([...leases].filter(([key]) => key.startsWith(owner + ':')).map(async ([key, item]) => {
      await command('umount', ['-l', root + '/' + item.source.id]);
      await item.lease.release(); leases.delete(key);
    }));
    if (results.some(item => item.status === 'rejected')) throw new Error('Source view release failed');
    retiring.delete(owner);
  }
  rpc = new WorkerRpc(process.stdin, process.stdout, async (method, { value, signal }) => {
    if (method === 'hello') return { pid: process.pid };
    if (method.startsWith('download.')) {
      const { owner, id } = value;
      nativeSourceOwnerPath(owner);
      nativeSourceOwnerPath(id);
      if (method === 'download.close') return await downloads.close(owner, id);
      if (retiring.has(owner)) throw new Error('Execution owner is stopping');
      if (method === 'download.open')
        return await downloads.open(owner, id, value.source, value.path, readCredential(value.source, value.credential), signal);
      if (method === 'download.read') return await downloads.read(owner, id, value.position, value.length, signal);
      if (method === 'download.verify') return await downloads.verify(owner, id, signal);
      throw new Error('Unknown download operation');
    }
    if(method==='files'){
      const root=nativeSourceOwnerPath(value.owner),item=leases.get(value.owner+':'+value.id);
      if(!item||item.source.revision!==value.revision||retiring.has(value.owner))throw new Error('共享目录未授权或已经断开');
      const controller=new AbortController();let active=operations.get(value.owner);if(!active)operations.set(value.owner,active=new Set());
      const operation={controller,task:Promise.resolve(undefined) as Promise<unknown>};active.add(operation);
      operation.task=files.request(value.owner,root+'/'+item.source.id,item.source.access,value.input,AbortSignal.any([signal,controller.signal]));
      try{return await operation.task;}finally{active.delete(operation);if(!active.size)operations.delete(value.owner);}
    }
    if (method === 'connect') {
      const owner = value.owner as string, root = nativeSourceOwnerPath(owner), source = value.source as ProtocolSource;
      validateSource(source, true);
      if (retiring.has(owner)) throw new Error('Execution owner is stopping');
      const stat = await lstat(root);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid execution source view');
      if (stat.uid !== 0) await chown(root, 0, 0);
      const key = owner + ':' + source.id;
      const previous = leases.get(key);
      if (previous) {
        if (JSON.stringify(previous.source) !== JSON.stringify(source)) throw new Error('Native source revision changed');
        return;
      }
      const operation = pending.get(key);
      if (operation) { await operation; return; }
      const task = (async () => {
        const credential = readCredential(source, value.credential);
        let lease: NativeSourceLease | undefined, staged = false, published = false;
        const stage = root + '-stage-' + source.id, target = root + '/' + source.id;
        try {
          lease = await protocols.acquire(source, { stop: async () => { await rpc.call('owner.stop', { owner }, { timeoutMs: 15_000 }); } }, signal, credential);
          signal.throwIfAborted();
          if (retiring.has(owner)) throw new Error('Execution owner is stopping');
          await mkdir(stage, { mode: 0o700 }); await mkdir(target, { mode: 0o755 });
          await command('mount', ['--bind', lease.path, stage]); staged = true;
          if (source.access === 'read') await command('mount', ['-o', 'remount,bind,ro', stage]);
          await command('mount', ['--bind', stage, target]); published = true;
          signal.throwIfAborted();
          if (retiring.has(owner)) throw new Error('Execution owner is stopping');
          await command('umount', [stage]); staged = false;
          await rm(stage, { recursive: true, force: true });
          leases.set(key, { lease, source }); lease = undefined;
        } catch (error) {
          if (published) await command('umount', ['-l', target]);
          if (staged) await command('umount', ['-l', stage]);
          await rm(stage, { recursive: true, force: true });
          await lease?.release();
          throw error;
        }
      })();
      pending.set(key, task);
      try { await task; } finally { if (pending.get(key) === task) pending.delete(key); }
      return;
    }
    if (method === 'release') { await release(value.owner); return; }
    if (method === 'revoke') { await protocols.revoke(value.id); return; }
    if (method === 'counts') return protocols.resourceCounts;
    if (method === 'close') {
      if (leases.size || pending.size) throw new Error('Native execution owners remain active');
      await protocols.close();
      setImmediate(() => { rpc.close(); process.stdin.destroy(); }); return;
    }
    throw new Error('Unknown native file protocol operation');
  });
  let shuttingDown: Promise<void> | undefined;
  const shutdown = () => shuttingDown ??= protocols.close().then(() => process.exit(0), () => process.exit(1));
  process.on('SIGTERM', () => void shutdown()); process.on('SIGINT', () => void shutdown());
  process.stdin.once('end', () => void shutdown());
} else if (mode === 'publish') {
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const value = JSON.parse(line); lines.close();
    if (typeof value.username !== 'string' || !value.username || /[:\r\n\0]/.test(value.username)
      || typeof value.password !== 'string' || !value.password || /[\r\n\0]/.test(value.password)
      || typeof value.address !== 'string' || !/^[0-9.]+:[0-9]+$/.test(value.address)) throw new Error('Invalid publication');
    const args = ['rclone', 'serve', 'webdav', '/export', '--addr', value.address, '--config', '/dev/null', '--log-level', 'ERROR', '--local-no-set-modtime',
      ...(value.fileName === undefined ? ['--exclude', '.pi/**', '--exclude', '.git/**'] : []),
      ...(value.readOnly ? ['--read-only'] : [])];
    if (value.fileName !== undefined) {
      if (typeof value.fileName !== 'string' || !value.fileName || /[\/\\\r\n\0]/.test(value.fileName)
        || ['.', '..', '.pi', '.git'].includes(value.fileName.toLowerCase())) throw new Error('Invalid publication filename');
      const list = '/tmp/files-' + randomUUID();
      await writeFile(list, value.fileName + '\n', { mode: 0o600 }); args.push('--files-from-raw', list);
    }
    process.execve!('/usr/bin/rclone', args, { PATH: '/usr/bin:/bin', RCLONE_USER: value.username, RCLONE_PASS: value.password });
    break;
  }
} else throw new Error('Invalid file protocol service mode');

function readCredential(source: ProtocolSource, credential?: ProtocolCredential) {
  if (!source.credentialRef) return undefined;
  if (!credential || typeof credential.username !== 'string' || typeof credential.password !== 'string')
    throw new Error('Invalid source credential');
  return credential;
}
