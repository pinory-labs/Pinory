import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, isAbsolute, posix } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileServerAddress } from '../../../resources/extension-runtime/file-server-address.ts';
import { fileSourceHostKey, knownHostLine } from './file-source-trust.ts';

export type ProtocolCredential = { username: string; password: string };
export type ProtocolSource = { id: string; revision: number; url: string; credentialRef?: string; hostKey?: string; access: 'read' | 'edit' };
export type NativeSourceLease = { path: string; release(): Promise<void> };
type Exit = { code: number | null; signal: NodeJS.Signals | null; error?: Error };
type Process = { child: ChildProcess; exited: Promise<Exit>; exit?: Exit; diagnostics: string };
type Owner = { stop(): Promise<void> };
type Mount = { key: string; source: ProtocolSource; path: string; process?: Process; ready: Promise<void>; setup?: Promise<void>; controller: AbortController;
  owners: Map<symbol, Owner>; retiring?: Promise<void>; idle?: ReturnType<typeof setTimeout>; directory: string };

const failure = (code: string, message: string) => Object.assign(new Error(message), { code });
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const keyOf = (source: ProtocolSource) => createHash('sha256').update(JSON.stringify(source)).digest('hex');

/** Trusted Linux system service. It manages rclone/FUSE, never implements a
 * network filesystem or decides which project/extension is authorized. Core
 * supplies a revision-bound source and a real execution owner's stop callback.
 * No process, credentials, mount or remote probe is created by registration. */
export class LinuxFileProtocols {
  private readonly mounts = new Map<string, Mount>();
  private readonly cooldown = new Map<string, number>();
  private readonly revocations = new Map<string, Promise<void>>();
  private readonly publishers = new Set<{ process: Process; close(): Promise<void> }>();
  private directory?: Promise<string>;
  private closed = false;
  private closing?: Promise<void>;
  private readonly options: { root: string; rclone: string; fusermount: string; capacity: number; idleMs: number; connectMs: number;
    allowInsecure: boolean; allowOther: boolean; credentials?: (reference: string, signal: AbortSignal) => Promise<ProtocolCredential> };

  constructor(options: Partial<LinuxFileProtocols['options']> = {}) {
    this.options = { root: tmpdir(), rclone: 'rclone', fusermount: 'fusermount3', capacity: 8, idleMs: 20_000,
      connectMs: 8_000, allowInsecure: false, allowOther: false, ...options };
    if (!Number.isSafeInteger(this.options.capacity) || this.options.capacity < 1
      || !Number.isFinite(this.options.idleMs) || this.options.idleMs < 1
      || !Number.isFinite(this.options.connectMs) || this.options.connectMs < 1) throw new Error('Invalid file protocol limits');
  }

  get resourceCounts() { return { mounts: this.mounts.size, publishers: this.publishers.size,
    owners: [...this.mounts.values()].reduce((n, item) => n + item.owners.size, 0) }; }

  /** A lease belongs to actual execution, not a browser tab or saved source.
   * Source/access generations share a connection, never an authorization. */
  async acquire(source: ProtocolSource, owner: Owner, signal?: AbortSignal, credential?: ProtocolCredential): Promise<NativeSourceLease> {
    signal?.throwIfAborted(); this.assertOpen(); validateSource(source, this.options.allowInsecure);
    if(this.revocations.has(source.id))throw failure('SOURCE_CLOSING','共享来源正在撤销');
    if ((this.cooldown.get(source.id) ?? 0) > Date.now()) throw failure('SOURCE_OFFLINE', '共享来源暂时离线，请稍后重试');
    const key = keyOf(source);
    let entry = this.mounts.get(key);
    if (entry?.retiring) throw failure('SOURCE_CLOSING', '共享来源正在断开');
    if (!entry) {
      if (this.mounts.size >= this.options.capacity) {
        const idle = [...this.mounts.values()].find(item => !item.owners.size && !item.retiring);
        if (idle) await this.retire(idle);
      }
      this.assertOpen();
      // Recheck after yielding; a concurrent caller can have taken the slot.
      entry = this.mounts.get(key);
      if (!entry) {
        if (this.mounts.size >= this.options.capacity) throw failure('SOURCE_BUSY', '共享连接已满，请稍后重试');
        entry = { key, source: { ...source }, path: '', directory: '', owners: new Map(), ready: Promise.resolve(), controller: new AbortController() };
        this.mounts.set(key, entry);
        entry.setup = this.connect(entry, credential);
        entry.ready = entry.setup.catch(async error => {
          this.cooldown.set(source.id, Date.now() + 2_000); this.trimCooldown();
          await this.retire(entry!); throw error;
        });
      }
    }
    clearTimeout(entry.idle); entry.idle = undefined;
    const token = Symbol(), selected = entry;
    selected.owners.set(token, owner);
    let released = false;
    const release = async () => {
      if (released) return; released = true; selected.owners.delete(token);
      if (!selected.owners.size && !selected.retiring) {
        selected.idle = setTimeout(() => { void this.retire(selected).catch(() => {}); }, this.options.idleMs);
        selected.idle.unref();
      }
    };
    try {
      await cancellable(selected.ready, signal);
      signal?.throwIfAborted(); this.assertOpen();
      if (selected.retiring || selected.process?.exit) throw failure('SOURCE_OFFLINE', '共享连接已断开');
      return { path: selected.path, release };
    } catch (error) { await release(); throw error; }
  }

  /** Stop owners first: lazy unmount alone cannot revoke their open handles.
   * A failed stop preserves the mount/slot for retry instead of claiming revoke. */
  async revoke(id: string): Promise<void> {
    const previous=this.revocations.get(id);if(previous)return previous;
    const task=Promise.resolve().then(async()=>{
      const results = await Promise.allSettled([...this.mounts.values()].filter(item => item.source.id === id).map(async item => {
        await stopOwners(item); await this.retire(item);
      }));
      throwFailures(results);
    }).finally(()=>{if(this.revocations.get(id)===task)this.revocations.delete(id);});
    this.revocations.set(id,task);return task;
  }

  /** rclone serves precisely this root; symlinks are not followed. Passwords go
   * through the child environment, never arguments, URLs or returned diagnostics.
   * External listeners require explicit TLS certificate/key configuration. */
  async publish(root: string, options: { port: number; credential: ProtocolCredential; access: 'read' | 'edit';
    address?: string; tls?: { certificate: string; key: string }; signal?: AbortSignal }): Promise<{ close(): Promise<void> }> {
    this.assertOpen(); assertLinux();
    if (!isAbsolute(root) || /[\0\r\n]/.test(root) || !Number.isSafeInteger(options.port) || options.port < 1 || options.port > 65535
      || !['read','edit'].includes(options.access)) throw new Error('Invalid protocol publication');
    const address = options.address ?? '127.0.0.1';
    if (!['127.0.0.1','::1'].includes(address) && !options.tls) throw new Error('External publication requires TLS');
    validateCredential(options.credential);
    if (this.publishers.size >= this.options.capacity) throw failure('SOURCE_BUSY', '共享发布连接已满');
    const process = launch(this.options.rclone, ['serve','webdav',resolve(root),'--addr',`${address.includes(':')?'['+address+']':address}:${options.port}`,
      '--config','/dev/null','--log-level','ERROR','--local-no-set-modtime', ...(options.access === 'read' ? ['--read-only'] : []),
      ...(options.tls ? ['--cert',options.tls.certificate,'--key',options.tls.key] : [])],
      { RCLONE_USER: options.credential.username, RCLONE_PASS: options.credential.password });
    let closing: Promise<void> | undefined;
    const entry = { process, close: () => closing ??= stopProcess(process).then(() => { this.publishers.delete(entry); }) };
    this.publishers.add(entry);
    const abort = () => { void entry.close().catch(() => {}); };
    options.signal?.addEventListener('abort', abort, { once: true });
    void process.exited.then(() => { this.publishers.delete(entry); options.signal?.removeEventListener('abort', abort); });
    try {
      const protocol = options.tls ? 'https' : 'http';
      const url = `${protocol}://${address.includes(':')?'['+address+']':address}:${options.port}/`;
      const deadline = Date.now() + this.options.connectMs;
      for (;;) {
        options.signal?.throwIfAborted();
        if (process.exit) throw failure('SOURCE_START_FAILED', '共享发布服务启动失败');
        try {
          const response = await fetch(url, { method: 'OPTIONS', redirect: 'error', signal: AbortSignal.timeout(300),
            headers: { authorization: 'Basic ' + Buffer.from(options.credential.username+':'+options.credential.password).toString('base64') } });
          await response.body?.cancel(); if (response.ok) break;
        } catch { /* Retry readiness only. Never replay a file mutation. */ }
        if (Date.now() > deadline) throw failure('SOURCE_TIMEOUT', '共享发布服务启动超时');
        await delay(30, undefined, { signal: options.signal });
      }
      return entry;
    } catch (error) { await entry.close(); throw error; }
  }

  close(): Promise<void> {
    this.closed = true;
    return this.closing ??= (async () => {
      const results = await Promise.allSettled([...this.mounts.values()].map(async item => { await stopOwners(item); await this.retire(item); }));
      results.push(...await Promise.allSettled([...this.publishers].map(item => item.close())));
      throwFailures(results);
      if (this.directory) await rm(await this.directory, { recursive: true, force: true });
    })().catch(error => { this.closing = undefined; throw error; });
  }

  private async connect(entry: Mount, suppliedCredential?: ProtocolCredential) {
    assertLinux();
    const controller = entry.controller, timer = setTimeout(() => controller.abort(failure('SOURCE_TIMEOUT','共享连接超时')), this.options.connectMs);
    try {
      const credential = suppliedCredential ?? (entry.source.credentialRef
        ? await cancellable(this.options.credentials?.(entry.source.credentialRef, controller.signal) ?? Promise.reject(new Error('Source credential provider unavailable')), controller.signal)
        : undefined);
      if (credential) validateCredential(credential);
      controller.signal.throwIfAborted();
      const address=fileServerAddress(entry.source.url);
      // SMB authentication and share lookup belong to rclone, not HTTP/Core.
      if(address.protocol==='webdav'){
        let probe: Response;
        for(;;){
          try { probe = await fetch(entry.source.url, { method: 'PROPFIND', redirect: 'error', signal: controller.signal,
            headers: { Depth:'0', ...(credential ? { authorization:'Basic '+Buffer.from(credential.username+':'+credential.password).toString('base64') } : {}) } });break; }
          catch(error){controller.signal.throwIfAborted();await delay(50,undefined,{signal:controller.signal});}
        }
        await probe.body?.cancel();
        if (!probe.ok) throw failure(probe.status===401||probe.status===403?'SOURCE_UNAUTHORIZED':'SOURCE_OFFLINE','共享来源无法访问');
      }
      this.directory ??= mkdir(this.options.root, { recursive: true, mode: 0o700 }).then(() => mkdtemp(join(this.options.root,'pinory-protocol-')));
      entry.directory = await mkdtemp(join(await this.directory,'mount-'));
      entry.path = join(entry.directory,'files'); await mkdir(entry.path, { mode: 0o700 });
      controller.signal.throwIfAborted();
      const obscure = credential ? await command(this.options.rclone, ['obscure','-'], credential.password+'\n', controller.signal) : undefined;
      if (entry.retiring || this.closed) throw failure('SOURCE_CLOSING','共享来源正在关闭');
      const domainUser=address.protocol==='smb'?credential?.username.split('\\'):undefined;
      if(domainUser&&(domainUser.length>2||domainUser.some(part=>!part)))throw new Error('SMB 用户名应使用“域名\\用户名”或普通用户名');
      let protocolEnvironment: Record<string,string>;
      switch (address.protocol) {
        case 'webdav':
          protocolEnvironment = { RCLONE_WEBDAV_URL: entry.source.url, ...(credential ? { RCLONE_WEBDAV_USER:credential.username, RCLONE_WEBDAV_PASS:obscure!.trim() } : {}) };
          break;
        case 'smb':
          protocolEnvironment = { RCLONE_SMB_HOST:address.host.includes(':')?'['+address.host+']':address.host,RCLONE_SMB_PORT:String(address.port),
            RCLONE_SMB_USER:domainUser?.at(-1)??'guest', ...(credential?{RCLONE_SMB_PASS:obscure!.trim()}:{}),
            ...(domainUser?.length===2?{RCLONE_SMB_DOMAIN:domainUser[0]!}:{}) };
          break;
        case 'sftp': {
          const knownHosts = join(entry.directory, 'known_hosts');
          await writeFile(knownHosts, knownHostLine(address, entry.source.hostKey!), { mode: 0o600, flag: 'wx' });
          protocolEnvironment = { RCLONE_SFTP_HOST:address.host, RCLONE_SFTP_PORT:String(address.port),
            RCLONE_SFTP_USER:credential!.username, RCLONE_SFTP_PASS:obscure!.trim(), RCLONE_SFTP_KNOWN_HOSTS_FILE:knownHosts,
            RCLONE_SFTP_SHELL_TYPE:'none', RCLONE_SFTP_DISABLE_HASHCHECK:'true', RCLONE_SFTP_SKIP_LINKS:'true' };
          break;
        }
      }
      controller.signal.throwIfAborted();
      const remoteRoot = address.protocol==='sftp' ? '/' : address.protocol==='smb' ? address.root : '';
      entry.process = launch(this.options.rclone, ['mount',`:${address.protocol}:${remoteRoot}`,entry.path,'--config','/dev/null',
        '--timeout','3s','--contimeout','2s','--low-level-retries','1','--retries','1',
        // SMB receives asynchronously: the socket's idle I/O timeout can expire
        // while a pooled connection is unused. Drain it before that deadline,
        // using the backend's own pool; no ECHO per file or business replay.
        ...(address.protocol==='smb'?['--smb-idle-timeout','2s']:[]),
        '--dir-cache-time','1s','--attr-timeout','1s','--buffer-size','256K','--vfs-cache-mode','off',
        '--log-level','ERROR', ...(this.options.allowOther ? ['--allow-other'] : []), ...(entry.source.access === 'read' ? ['--read-only'] : [])],
        protocolEnvironment);
      // /proc is local kernel state. Do not stat the remote root to test readiness.
      while (!await isMounted(entry.path)) {
        controller.signal.throwIfAborted();
        if (entry.process.exit) {
          if(/didn't find backend|unknown backend/i.test(entry.process.diagnostics))
            throw failure('SOURCE_UNSUPPORTED',`当前系统镜像缺少 ${address.label} 后端，请更新协议组件`);
          if(address.protocol==='sftp'&&/key mismatch|key is unknown|knownhosts:/i.test(entry.process.diagnostics))
            throw failure('SOURCE_HOST_KEY_MISMATCH','SFTP 服务器公钥与已保存的公钥不符，请联系服务器管理员核对');
          throw failure('SOURCE_START_FAILED','无法建立原生共享目录，请检查系统协议组件、凭据和连接配置');
        }
        await delay(20, undefined, { signal: controller.signal });
      }
      void entry.process.exited.then(() => {
        if (!entry.retiring) {
          this.cooldown.set(entry.source.id, Date.now()+2_000); this.trimCooldown();
          void stopOwners(entry).then(() => this.retire(entry)).catch(() => {});
        }
      });
    } finally { clearTimeout(timer); }
  }

  private retire(entry: Mount): Promise<void> {
    if (entry.retiring) return entry.retiring;
    clearTimeout(entry.idle); entry.idle = undefined;
    entry.controller.abort(failure('SOURCE_CLOSING','共享来源正在断开'));
    return entry.retiring = (async () => {
      // setup is the raw operation, not ready (whose catch retires this entry).
      await entry.setup?.catch(()=>{});
      if (entry.process) await stopProcess(entry.process);
      if (entry.path && await isMounted(entry.path)) await command(this.options.fusermount,['-uz',entry.path]);
      if (entry.path && await isMounted(entry.path)) throw failure('SOURCE_CLOSE_FAILED','不能确认共享目录已卸载');
      if (entry.directory) await rm(entry.directory, { recursive: true, force: true });
      if (this.mounts.get(entry.key) === entry) this.mounts.delete(entry.key);
    })().catch(error => { entry.retiring = undefined; throw error; });
  }
  private assertOpen() { if (this.closed) throw failure('SOURCE_CLOSED','文件协议服务已关闭'); }
  private trimCooldown() {
    for (const [id,until] of this.cooldown) if (until <= Date.now()) this.cooldown.delete(id);
    while (this.cooldown.size > 1024) this.cooldown.delete(this.cooldown.keys().next().value!);
  }
}

export function validateSource(source: ProtocolSource, allowInsecure = false): void {
  if (!source || !uuid.test(source.id) || !Number.isSafeInteger(source.revision) || source.revision < 1
    || !['read','edit'].includes(source.access) || typeof source.url !== 'string'
    || source.credentialRef !== undefined && (typeof source.credentialRef !== 'string' || !source.credentialRef || source.credentialRef.length > 512)) throw new Error('Invalid protocol source');
  const address = fileServerAddress(source.url), url = new URL(address.url);
  fileSourceHostKey(address, source.hostKey);
  if (address.protocol === 'sftp' && !source.credentialRef) throw new Error('SFTP 需要保险库凭据');
  if (url.protocol === 'http:' && !allowInsecure && !['127.0.0.1','[::1]','localhost'].includes(url.hostname)) throw new Error('Invalid or insecure WebDAV URL');
}
export function nativeSourceChild(root: string, path: string): string {
  if (typeof path !== 'string' || path.includes('\\') || /[\0-\x1f]/.test(path)) throw new Error('Invalid source path');
  const result = posix.resolve(root,path), rest = posix.relative(root,result);
  if (posix.isAbsolute(rest) || rest === '..' || rest.startsWith('../')) throw new Error('Source path escapes its root');
  return result;
}
export const createProtocolCredential = (): ProtocolCredential => ({ username: 'pinory', password: randomBytes(32).toString('base64url') });
function validateCredential(value: ProtocolCredential) {
  if (!value || typeof value.username !== 'string' || !value.username || /[:\0\r\n]/.test(value.username)
    || typeof value.password !== 'string' || !value.password || /[\0\r\n]/.test(value.password)) throw new Error('Invalid source credential');
}
function assertLinux() { if (process.platform !== 'linux') throw failure('SOURCE_UNSUPPORTED','原生协议适配器需要 Linux 系统执行环境'); }
async function isMounted(path: string) {
  return (await readFile('/proc/self/mountinfo','utf8')).split('\n').some(line => {
    const field = line.split(' ')[4]; return field?.replace(/\\([0-7]{3})/g,(_,octal) => String.fromCharCode(parseInt(octal,8))) === path;
  });
}
function launch(executable: string, args: string[], env: Record<string,string> = {}): Process {
  // util-linux owns the parent-death contract. A killed manager must not leave
  // FUSE/network workers alive; ordinary task code never receives this handle.
  const child = spawn('/usr/bin/setpriv',['--pdeathsig','KILL','--',executable,...args],{ env:{ PATH:process.env.PATH, LANG:'C.UTF-8', ...env }, windowsHide:true, stdio:['pipe','ignore','pipe'] });
  const process_: Process = { child, diagnostics:'', exited:Promise.resolve({code:null,signal:null}) };
  process_.exited = new Promise(done => {
    child.once('error', error => { process_.exit = {code:null,signal:null,error}; done(process_.exit); });
    child.once('exit',(code,signal) => { process_.exit ??= {code,signal}; done(process_.exit); });
  });
  child.stdin?.on('error',()=>{});
  child.stderr?.on('data',chunk => { process_.diagnostics = (process_.diagnostics+chunk).slice(-4096); });
  return process_;
}
async function stopProcess(process_: Process) {
  if (process_.exit) return;
  process_.child.kill('SIGTERM');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const exited = await Promise.race([process_.exited.then(()=>true),new Promise<false>(done => { timer=setTimeout(()=>done(false),1500); })]);
    if (!exited) { process_.child.kill('SIGKILL'); await cancellable(process_.exited,AbortSignal.timeout(3000)); }
  } finally { clearTimeout(timer); }
}
async function command(executable: string, args: string[], stdin?: string, signal = AbortSignal.timeout(4000)): Promise<string> {
  signal.throwIfAborted();
  const child=spawn('/usr/bin/setpriv',['--pdeathsig','KILL','--',executable,...args],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  let output=''; child.stdin.on('error',()=>{}); child.stdout.on('data',chunk=>{if(output.length<65536)output+=chunk;});
  const exited=new Promise<number|null>((done,reject)=>{child.once('error',reject);child.once('exit',done);});
  const abort=()=>{child.kill('SIGKILL');};signal.addEventListener('abort',abort,{once:true});
  try {child.stdin.end(stdin);if(signal.aborted)abort();const code=await cancellable(exited,AbortSignal.timeout(7000));signal.throwIfAborted();
    if(code!==0)throw failure('SOURCE_EXECUTION_FAILED','文件协议系统操作失败');return output;
  }finally{signal.removeEventListener('abort',abort);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
}
async function stopOwners(entry: Mount) { throwFailures(await Promise.allSettled([...new Set(entry.owners.values())].map(owner => owner.stop()))); }
function throwFailures(results: PromiseSettledResult<unknown>[]) {
  const errors = results.flatMap(result => result.status==='rejected'?[result.reason]:[]);
  if (errors.length) throw new AggregateError(errors,'文件协议资源未完全释放');
}
async function cancellable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise; signal.throwIfAborted();
  return new Promise((resolve,reject) => {
    const abort = () => { cleanup(); reject(signal.reason); }, cleanup = () => signal.removeEventListener('abort',abort);
    signal.addEventListener('abort',abort,{once:true});
    promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}
