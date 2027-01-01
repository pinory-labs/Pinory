import { spawn, type ChildProcess } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomInt, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { buildDir, runtimeDir } from '../paths.ts';
import { containerInvocation, type ContainerEngine } from '../security/sandbox/container-engine.ts';
import { runContainerCommand } from '../security/sandbox/container-command.ts';
import { WorkerRpc } from '../security/worker-rpc.ts';
import { createProtocolCredential, type ProtocolCredential } from './file-protocol.ts';
import type { NativeExecutionSources, NativeSourceBinding } from './native-source-view.ts';
import { createSharedFileReference } from '../../../resources/extension-runtime/file-references.mjs';
import { BinaryFileError, staleBinaryFile } from '../security/binary-storage.ts';

type Publisher = { ready: Promise<{ url: string; credential: ProtocolCredential }>; users: number; name: string;
  engine: ContainerEngine; child?: ChildProcess; idle?: ReturnType<typeof setTimeout>; closing?: Promise<void> };
const publishers = new Map<string, Publisher>();
const sessions = new Map<string, Promise<Session>>();
const sourceOwners = new Map<string, Set<DockerNativeSources>>();
const revocationReply = new AsyncLocalStorage<{ owner: NativeExecutionSources; defer(stop: () => Promise<void>): void }>();
/** A source manager can revoke its own mount. Commit denies new access now;
 * the caller's execution stops after its current response, with a hard deadline
 * supplied by the normal module lifecycle. Other owners stop immediately. */
export function withNativeSourceRevocationReply<T>(owner: NativeExecutionSources, defer: (stop: () => Promise<void>) => void, run: () => T): T {
  return revocationReply.run({owner,defer},run);
}
const idleMs = 20_000, capacity = 8;
const serviceEntry = '/pinory/worker/file-protocol-service.mjs';
/** Local lifecycle diagnostics; no credentials, roots or remote probes. */
export function nativeFileSourceResourceCounts() {
  return { managers: sessions.size, publishers: publishers.size,
    owners: new Set([...sourceOwners.values()].flatMap(owners => [...owners])).size };
}
type Options = { engine: ContainerEngine; container: string; node: string; image: string;
  hostPath(path: string): string; stop(): Promise<void>; owner: string };

/** Execution-owned capability. No process/connection starts until mount() is
 * requested through the bound, authorized Host API. Saved sources cost no work. */
export class DockerNativeSources implements NativeExecutionSources {
  onRevoke?: () => Promise<void>;
  private readonly bindings = new Map<string, { source: NativeSourceBinding; release(): Promise<void> }>();
  private readonly pending = new Map<string, Promise<string>>();
  private readonly downloads = new Set<AbortController>();
  private session?: Session;
  private closed = false;
  private nativeViewUsed = false;
  private closing?: Promise<void>;
  private readonly options: Options;
  constructor(options: Options) { this.options = options; }
  get id() { return this.options.owner; }
  contains(id:string,revision:number){return !this.closed&&this.bindings.get(id)?.source.revision===revision;}
  usesCredentialProvider(provider:string){return [...this.bindings.values()].some(item=>item.source.protocol?.credentialProvider===provider);}
  /** Stop new mounts before task termination; report whether trusted unmount cleanup is needed. */
  beginClose(): boolean {
    this.closed = true;
    for (const download of this.downloads) download.abort();
    return this.nativeViewUsed;
  }
  private async manager() {
    const session = this.session ??= await sessionFor(this.options);
    if (this.closed) { scheduleSessionClose(session); throw new Error('Execution owner has stopped'); }
    session.owners.set(this.id, this);
    clearTimeout(session.idle);
    this.nativeViewUsed = true;
    return session;
  }
  stop() { return this.onRevoke?.() ?? this.options.stop(); }
  mount(source: NativeSourceBinding, signal?: AbortSignal): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Execution owner has stopped'));
    signal?.throwIfAborted();
    source.protocol?.assertCurrent?.();
    const previous = this.bindings.get(source.id);
    if (previous) {
      if (bindingKey(previous.source) !== bindingKey(source)) return Promise.reject(new Error('Shared source changed; reopen the execution'));
      return Promise.resolve(nativeRoot(source));
    }
    const pending = this.pending.get(source.id); if (pending) return pending;
    const task = (async () => {
      const publication = source.protocol?{url:source.protocol.url,credential:source.protocol.credential,release:async()=>{}}:await acquirePublisher(this.options, source);
      try {
        signal?.throwIfAborted();
        if (this.closed) throw new Error('Execution owner has stopped');
        const session = await this.manager();
        await session.rpc.call('connect', { owner: this.id, source: { id: source.id, revision: source.revision,
          access: source.access, url: publication.url, ...(source.protocol?.hostKey?{hostKey:source.protocol.hostKey}:{}),
          ...(publication.credential?{credentialRef: source.id + ':' + source.revision + ':' + source.access + ':' + (source.protocol?.credentialGeneration??0)}:{}) },
          credential: publication.credential }, { signal, timeoutMs: 12_000 });
        signal?.throwIfAborted();
        if (this.closed) throw new Error('Execution owner has stopped');
        try{source.protocol?.assertCurrent?.();}catch(error){
          this.beginClose();setImmediate(()=>{void this.stop().catch(()=>{});});throw error;
        }
        this.bindings.set(source.id, { source: bindingMetadata(source), release: publication.release });
        let owners = sourceOwners.get(source.id);
        if (!owners) sourceOwners.set(source.id, owners = new Set());
        owners.add(this);
        return nativeRoot(source);
      } catch (error) { await publication.release(); throw error; }
    })();
    this.pending.set(source.id, task);
    void task.finally(() => { if (this.pending.get(source.id) === task) this.pending.delete(source.id); }).catch(() => {});
    return task;
  }
  reference(path: string): string | undefined {
    for (const [id, item] of this.bindings) {
      const root = nativeRoot(item.source);
      if (path === root || path.startsWith(root + '/')) {
        const rest = path.slice(root.length).replace(/^\//, '');
        if (rest.split('/').some(part => part === '.' || part === '..') || /[\\\0]/.test(rest)) throw new Error('Invalid shared path');
        return createSharedFileReference(id, rest);
      }
    }
    return undefined;
  }
  async request(source:NativeSourceBinding,input:import('../../../resources/extension-runtime/workspace-contract.ts').WorkspaceFileRequest,signal?:AbortSignal):Promise<unknown>{
    await this.mount(source,signal);
    return this.session!.rpc.call('files',{owner:this.id,id:source.id,revision:source.revision,input},{signal,timeoutMs:15_000});
  }
  async download(source: NativeSourceBinding, path: string, signal: AbortSignal) {
    const protocol = source.protocol;
    if (!protocol || this.closed) throw new Error('Execution owner has stopped');
    signal.throwIfAborted();
    const assertCurrent = protocol.assertCurrent;
    assertCurrent?.();
    const stop = new AbortController();
    this.downloads.add(stop);
    const combined = AbortSignal.any([signal, stop.signal]);
    const file = { owner: this.id, id: randomUUID() };
    let session: Session | undefined, closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
      // Keep the owner registered on failure so close() can still release all
      // of its protocol resources before the project container lease ends.
      if (session && !session.failed) await session.rpc.call('download.close', file, { timeoutMs: 10_000 });
      this.downloads.delete(stop);
      if (session && this.session === session && !this.closed && !this.downloads.size && !this.bindings.size && !this.pending.size) {
        session.owners.delete(this.id);
        this.session = undefined;
        scheduleSessionClose(session);
      }
    })();
    const call = async <T>(method: string, data = {}) => {
      combined.throwIfAborted();
      try { return await session!.rpc.call<T>(method, { ...file, ...data }, { signal: combined, timeoutMs: 12_000 }); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'FILE_VERSION_CONFLICT') throw staleBinaryFile();
        if (code === 'FILE_TRANSFER_BUSY' || code === 'SOURCE_BUSY') throw new BinaryFileError(429, 'FILE_TRANSFER_BUSY', '服务器文件下载繁忙，请稍后重试');
        if (['ENOENT', 'ELOOP', 'ENOTDIR', 'FILE_NOT_AVAILABLE'].includes(code ?? ''))
          throw new BinaryFileError(404, 'FILE_NOT_AVAILABLE', '服务器文件不存在或不可读取');
        combined.throwIfAborted();
        throw new BinaryFileError(502, 'FILE_SOURCE_UNAVAILABLE', '无法读取服务器文件，请检查连接、访问权限及服务器公钥后重试');
      }
    };
    try {
      session = await this.manager();
      assertCurrent?.();
      const { size } = await call<{ size: number }>('download.open', {
        source: { id: source.id, revision: source.revision, access: 'read', url: protocol.url, hostKey: protocol.hostKey,
          ...(protocol.credential ? { credentialRef: `${source.id}:${source.revision}:read:${protocol.credentialGeneration}` } : {}) },
        path, credential: protocol.credential,
      });
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid protocol file size');
      return {
        size, close,
        verify: async () => { await call('download.verify'); },
        async read(buffer: Buffer, offset: number, length: number, position: number) {
          const data = await call<string>('download.read', { position, length });
          if (typeof data !== 'string' || data.length > Math.ceil(length / 3) * 4) throw new Error('Invalid protocol file block');
          const bytes = Buffer.from(data, 'base64');
          if (bytes.length > length) throw new Error('Invalid protocol file length');
          return { bytesRead: bytes.copy(buffer, offset) };
        },
      };
    } catch (error) {
      try { await close(); }
      catch (cleanup) { console.warn('[Pinory] Could not close a server download', (cleanup as Error).name); }
      throw error;
    }
  }
  /** Called only after the actual task/descendants have stopped. */
  close(): Promise<void> {
    this.beginClose();
    return this.closing ??= (async () => {
      await Promise.allSettled(this.pending.values());
      if (this.session) {
        // A failed manager is followed by trusted cleanup of this owner's
        // remaining mounts in Docker's task cleanup, never by slot reuse.
        if (!this.session.failed) await this.session.rpc.call('release', { owner: this.id }, { timeoutMs: 15_000 });
        this.session.owners.delete(this.id);
        scheduleSessionClose(this.session);
      }
      for (const [id, item] of this.bindings) {
        await item.release();
        const owners = sourceOwners.get(id); owners?.delete(this);
        if (!owners?.size) sourceOwners.delete(id);
      }
      this.bindings.clear();
      this.downloads.clear();
    })().catch(error => { this.closing = undefined; throw error; });
  }
}

export async function revokeNativeFileSource(id: string) {
  const reply = revocationReply.getStore();
  const results = await Promise.allSettled([...(sourceOwners.get(id) ?? [])].map(owner => {
    if (reply?.owner === owner) { reply.defer(() => owner.stop()); return; }
    return owner.stop();
  }));
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length) throw new AggregateError(errors, 'Native source owners could not be stopped');
}
export async function closeNativeFileSources() {
  const owners = new Set([...sourceOwners.values()].flatMap(owners => [...owners]));
  const stopped = await Promise.allSettled([...owners].map(owner => owner.stop()));
  if (stopped.some(item => item.status === 'rejected')) throw new Error('Native executions have not stopped');
  const managers = await Promise.allSettled([...sessions.values()].map(async promise => {
    const session = await promise;
    await closeSession(session);
  }));
  const publications = await Promise.allSettled([...publishers].map(([key, item]) => closePublisher(key, item)));
  if ([...managers, ...publications].some(item => item.status === 'rejected')) throw new Error('Native file services did not fully stop');
}
/** Invalidation walks only live execution metadata, never saved remote sources. */
export async function revokeNativeFileCredentialProvider(provider:string){
  const owners=new Set([...sourceOwners.values()].flatMap(items=>[...items]).filter(owner=>owner.usesCredentialProvider(provider)));
  for(const owner of owners)owner.beginClose();
  const results=await Promise.allSettled([...owners].map(owner=>owner.stop()));
  const errors=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
  if(errors.length)throw new AggregateError(errors,'Credential holders could not be stopped');
}
function nativeRoot(source: NativeSourceBinding) { return '/pinory/shared/' + source.id + (source.fileName ? '/' + source.fileName : ''); }
function bindingMetadata(source:NativeSourceBinding){
  const protocol=source.protocol;
  return protocol?{...source,protocol:{url:protocol.url,hostKey:protocol.hostKey,credentialProvider:protocol.credentialProvider,credentialGeneration:protocol.credentialGeneration}}:source;
}
function bindingKey(source:NativeSourceBinding){return JSON.stringify(bindingMetadata(source));}

type Session = { key: string; options: Options; rpc: WorkerRpc; child: ChildProcess; owners: Map<string, DockerNativeSources>;
  failed: boolean; exited: Promise<void>; pid?: number; idle?: ReturnType<typeof setTimeout>; closing?: Promise<void> };
async function sessionFor(options: Options): Promise<Session> {
  const key = JSON.stringify([options.engine, options.container]);
  let pending = sessions.get(key);
  if (!pending) {
    if (sessions.size >= capacity) throw new Error('Native source managers are busy');
    let started = false;
    pending = (async () => {
      if (!existsSync(join(buildDir, 'server/file-protocol-service.mjs'))) throw new Error('Build the file protocol service before native sharing');
      const invocation = await containerInvocation(options.engine, ['exec', '--interactive', '--user', '0:0', options.container, options.node, serviceEntry, 'serve']);
      const child = spawn(invocation.executable, invocation.arguments, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      started = true;
      if (process.env.PINORY_TRACE_FILE_PROTOCOLS === '1') child.stderr.on('data', chunk => process.stderr.write(chunk));
      else child.stderr.resume();
      child.stdin.on('error', () => {});
      const exited = new Promise<void>(done => { child.once('close', () => done()); child.once('error', () => done()); });
      const session: Session = { key, options, child, exited, owners: new Map(), failed: false, rpc: undefined! };
      session.rpc = new WorkerRpc(child.stdout, child.stdin, async (method, { value }) => {
        if (method !== 'owner.stop') throw new Error('Unknown file service request');
        const owner = session.owners.get(value.owner);
        if (owner) await owner.stop();
      });
      const fail = () => {
        if (session.failed || session.closing) return; session.failed = true;
        session.rpc.close(new Error('Native file service disconnected'));
        void Promise.allSettled([...session.owners.values()].map(owner => owner.stop())).then(async () => {
          if (!session.owners.size) await closeSession(session);
        }).catch(() => {});
      };
      child.once('error', fail); child.once('exit', fail); session.rpc.onclose = fail;
      try {
        const hello=await session.rpc.call('hello', undefined, { timeoutMs: 5000 });
        if (!Number.isSafeInteger(hello?.pid) || hello.pid<2) throw new Error('Invalid native manager identity');
        session.pid=hello.pid;
      } catch(error) {
        session.failed = true;
        // Keep a failed physical slot until actual exit/cleanup is confirmed.
        // Waiting for a broken management pipe must itself have a deadline.
        await closeSession(session);
        throw error;
      }
      return session;
    })();
    sessions.set(key, pending);
    void pending.catch(() => { if (!started && sessions.get(key) === pending) sessions.delete(key); });
  }
  const session = await pending;
  if (session.closing || session.failed) throw new Error('Native source manager is closing');
  return session;
}
function scheduleSessionClose(session: Session) {
  if (session.owners.size) return;
  if (session.failed) { void closeSession(session).catch(() => {}); return; }
  clearTimeout(session.idle);
  session.idle = setTimeout(() => {
    if (session.owners.size) return;
    void closeSession(session).catch(() => {});
  }, idleMs);
  session.idle.unref();
}
function closeSession(session: Session): Promise<void> {
  return session.closing ??= (async () => {
    clearTimeout(session.idle);
    if (session.owners.size) throw new Error('Native source owners remain');
    try { if (!session.failed) await session.rpc.call('close', undefined, { timeoutMs: 8000 }); }
    catch { session.failed=true; }
    finally { session.child.stdin?.end(); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gone = await Promise.race([session.exited.then(() => true), new Promise<false>(done => { timer=setTimeout(()=>done(false),3000); })]);
    clearTimeout(timer);
    if (!gone) throw new Error('Cannot confirm native source manager exit');
    if (session.failed && session.pid) {
      // Kernel mount records are local. A dead FUSE process can leave a mount
      // entry, so stop confirmation alone cannot recycle this physical slot.
      const root='/tmp/pinory-protocol-manager-'+session.pid;
      const script="const fs=require('node:fs'),cp=require('node:child_process'),root=process.argv[1];for(const p of fs.readFileSync('/proc/self/mountinfo','utf8').split('\\n').map(l=>l.split(' ')[4]).filter(p=>p&&p.startsWith(root+'/')).sort((a,b)=>b.length-a.length))cp.execFileSync('umount',['-l',p]);if(fs.existsSync(root)){if(fs.lstatSync(root).isSymbolicLink())throw Error('Invalid manager root');fs.rmSync(root,{recursive:true,force:true})}";
      const result=await runContainerCommand(session.options.engine,['exec','--user','0:0',session.options.container,session.options.node,'-e',script,root],5000);
      if (result.code!==0||result.timedOut) throw new Error('Native manager mounts have not been reclaimed');
    }
    sessions.delete(session.key);
  })().catch(error => { session.closing = undefined; throw error; });
}
async function acquirePublisher(options: Options, source: NativeSourceBinding) {
  const key = JSON.stringify([options.engine, source]);
  let entry = publishers.get(key);
  if (entry?.closing) throw new Error('Shared publisher is closing');
  if (!entry) {
    if (publishers.size >= capacity) throw new Error('Shared publishers are busy');
    entry = { name: 'pinory-share-' + randomUUID(), engine: options.engine, users: 0, ready: undefined! };
    publishers.set(key, entry);
    const selected = entry;
    entry.ready = (async () => {
      const state = await runContainerCommand(options.engine, ['inspect', '--format', '{{json .NetworkSettings.Networks}}', options.container], 5000);
      if (state.code !== 0 || state.timedOut) throw new Error('Cannot resolve private project network');
      const networks = Object.values(JSON.parse(state.stdout ?? '{}')) as Array<{ Gateway?: string }>;
      const gateway = networks[0]?.Gateway;
      if (!gateway || !/^\d+\.\d+\.\d+\.\d+$/.test(gateway)) throw new Error('Private protocol gateway is unavailable');
      const port = randomInt(32768, 61000), credential = createProtocolCredential();
      const mount = (path: string, target: string, readOnly = true) => {
        const actual = options.hostPath(path);
        if (/[\0\r\n,]/.test(actual)) throw new Error('Invalid publication mount');
        return ['--mount', 'type=bind,source=' + actual + ',target=' + target + (readOnly ? ',readonly' : '')];
      };
      // The trusted publisher sees exactly one authorized original and runtime
      // inputs. No project-root pool, host drives, socket or privileged device.
      const args = ['run', '--rm', '--interactive', '--name', selected.name, '--network', 'host', '--read-only', '--cap-drop=ALL',
        '--label', 'io.pinory.file-source=' + source.id,
        '--security-opt=no-new-privileges', '--pids-limit', '32', '--memory', '128m', '--cpus', '1', '--tmpfs', '/tmp:rw,nosuid,nodev',
        '--user', '0:0', ...mount(source.root, '/export', source.access === 'read'), ...mount(runtimeDir, '/pinory/runtime'),
        ...mount(join(buildDir, 'server'), '/pinory/worker'), '--entrypoint', options.node, options.image, serviceEntry, 'publish'];
      const invocation = await containerInvocation(options.engine, args);
      const child = spawn(invocation.executable, invocation.arguments, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      selected.child = child; child.stdout.resume();
      if (process.env.PINORY_TRACE_FILE_PROTOCOLS === '1') child.stderr.on('data', chunk => process.stderr.write(chunk));
      else child.stderr.resume();
      child.stdin.on('error', () => {});
      child.once('error', () => { void closePublisher(key, selected).catch(() => {}); });
      child.once('exit', () => {
        if (selected.closing) return;
        void revokeNativeFileSource(source.id).then(() => closePublisher(key, selected)).catch(() => {});
      });
      child.stdin.end(JSON.stringify({ ...credential, address: gateway + ':' + port, readOnly: source.access === 'read', fileName: source.fileName }) + '\n');
      return { url: 'http://' + gateway + ':' + port + '/', credential };
    })();
    void entry.ready.catch(() => closePublisher(key, selected)).catch(() => {});
  }
  const selected = entry; selected.users++; clearTimeout(selected.idle);
  let released = false;
  const release = async () => {
    if (released) return; released = true; selected.users--;
    if (!selected.users && !selected.closing) {
      selected.idle = setTimeout(() => { void closePublisher(key, selected).catch(() => {}); }, idleMs); selected.idle.unref();
    }
  };
  try { return { ...await selected.ready, release }; } catch (error) { await release(); throw error; }
}
async function closePublisher(key: string, entry: Publisher): Promise<void> {
  return entry.closing ??= (async () => {
    clearTimeout(entry.idle);
    const result = await runContainerCommand(entry.engine, ['rm', '--force', entry.name], 10_000);
    if (result.timedOut || result.code !== 0 && !/no such container/i.test(result.stderr)) throw new Error('Cannot confirm shared publisher has stopped');
    entry.child?.stdin?.destroy();
    if (publishers.get(key) === entry) publishers.delete(key);
  })().catch(error => { entry.closing = undefined; throw error; });
}
