import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { projectRoot } from "../../paths.ts";
import { removeContainer } from "./container-cleanup.ts";
import { assertContainerEngineReady, runContainerCommand, type RunContainerCommand } from "./container-command.ts";
import { holdContainerEngine, type ContainerEngine } from "./container-engine.ts";
import { RunnerUnavailableError } from "./types.ts";
import { suspendCurrentProjectTask, transitionProjectContainer } from "../../project-execution-gate.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 20);
const installation = digest(projectRoot);
type Entry = {
  key: string; project: string; runtime: ContainerEngine; name: string; active: number; activeTasks: number; specificationHash: string; specification: string[]; network?: string;
  ready: Promise<void>; checking?: Promise<boolean>; retiring?: Promise<void>; transition?: Promise<void>;
  transitionTarget?: { specificationHash: string; runtimeHash: string }; idleWaiters: Array<() => void>;
  releaseEngine: () => void;
};
export type ContainerLease = { name: string; release(): void };
export type ContainerLeaseKind = "task" | "service";

/** The project is the trust boundary. Different outer grants never share a container. */
export class ProjectContainerPool {
  private entries = new Map<string, Entry>();
  private owner = randomUUID().slice(0, 8);
  private closed = false;
  private run: RunContainerCommand;
  constructor(run: RunContainerCommand = runContainerCommand) {
    this.run = run;
  }

  async acquire(project: string, runtime: ContainerEngine, specification: string[], signal?: AbortSignal, kind: ContainerLeaseKind = "task"): Promise<ContainerLease> {
    const normalizedProject = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
    const key = digest(normalizedProject);
    return await this.acquireInOrder(project, runtime, specification, signal, key, kind);
  }

  private async acquireInOrder(project: string, runtime: ContainerEngine, specification: string[], signal: AbortSignal | undefined, key: string, kind: ContainerLeaseKind): Promise<ContainerLease> {
    // A project is the container trust boundary. The specification is the
    // fixed boundary of that project, not a second pool key. If a later task
    // asks for a wider or different boundary, reject it instead of silently
    // creating another container for the same project.
    const normalizedProject = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
    const projectKey = digest(normalizedProject);
    const specificationHash = digest(JSON.stringify(specification));
    const runtimeHash = digest(JSON.stringify(runtime));
    for (let attempt = 0; attempt < 3; attempt++) {
      signal?.throwIfAborted();
      if (this.closed) throw new RunnerUnavailableError("container", "执行服务正在关闭");
      let entry = this.entries.get(key);
      if (entry?.retiring) { await entry.retiring; continue; }
      if (entry?.transition) {
        // Once an outer boundary replacement is queued, no new lease may
        // enter the draining generation. Requests for that exact replacement
        // wait behind it; stale or conflicting snapshots fail explicitly so
        // they cannot trigger a reverse replacement when the queue drains.
        if (!entry.transitionTarget || entry.transitionTarget.specificationHash !== specificationHash
          || entry.transitionTarget.runtimeHash !== runtimeHash)
          throw new RunnerUnavailableError("container", "项目隔离配置已更新，请使用最新配置重新提交任务");
        const resume = suspendCurrentProjectTask(project);
        try { await waitForQueue(entry.transition, signal); } finally { resume(); }
        continue;
      }
      if (entry && (entry.specificationHash !== specificationHash || digest(JSON.stringify(entry.runtime)) !== runtimeHash)) {
        const changed = entry.specificationHash !== specificationHash ? boundaryChanges(entry.specification, specification) : "容器引擎";
        console.info("[Pinory] project environment boundary queued", { project: entry.project, container: entry.name, active: entry.active, changed });
        entry.transitionTarget = { specificationHash, runtimeHash };
        const transition = this.transition(entry);
        entry.transition = transition;
        await waitForQueue(transition, signal);
        continue;
      }
      const reused = Boolean(entry);
      if (!entry) {
        const name = "pinory-" + installation.slice(0, 8) + "-" + projectKey + "-" + randomUUID().slice(0, 8);
        entry = { key, project: resolve(project), runtime, name, active: 0, activeTasks: 0, specificationHash, specification: [...specification], ready: Promise.resolve(), idleWaiters: [], releaseEngine: holdContainerEngine(runtime) };
        this.entries.set(key, entry);
        const created = entry;
        entry.ready = this.create(entry, specification).catch(error => {
          created.releaseEngine();
          if (this.entries.get(key) === created) this.entries.delete(key);
          throw error;
        });
      }
      this.retain(entry, kind);
      try {
        await entry.ready;
        signal?.throwIfAborted();
        if (entry.retiring || this.closed) throw new RunnerUnavailableError("container", "项目执行环境已关闭，请重新执行");
        if (reused && !await this.running(entry)) {
          await this.retire(entry);
          this.release(entry, kind);
          continue;
        }
        if (entry.retiring) throw new RunnerUnavailableError("container", "项目执行环境已关闭，请重新执行");
      } catch (error) { this.release(entry, kind); throw error; }
      let released = false;
      return { name: entry.name, release: () => { if (!released) { released = true; this.release(entry!, kind); } } };
    }
    throw new RunnerUnavailableError("container", "项目环境连续失效，请检测隔离环境");
  }

  private running(entry: Entry): Promise<boolean> {
    if (entry.checking) return entry.checking;
    entry.checking = (async () => {
      const state = await this.run(entry.runtime, ["inspect", "--format", "{{.State.Running}}", entry.name], 5000);
      if (state.code === 0) return state.stdout?.trim() === "true";
      if (!state.timedOut && /no such (?:container|object)|container .* (?:does not exist|not found)/i.test(state.stderr)) return false;
      throw new RunnerUnavailableError("container", "无法检测项目环境：" + (state.timedOut ? "引擎超时" : state.stderr));
    })().finally(() => { entry.checking = undefined; });
    return entry.checking;
  }

  private async create(entry: Entry, specification: string[]): Promise<void> {
    const args = [...specification];
    const bridge = args.findIndex((value, index) => value === "--network=bridge" || value === "--network" && args[index + 1] === "bridge");
    if (bridge >= 0) {
      entry.network = entry.name + "-net";
      const network = await this.run(entry.runtime, ["network", "create", "--driver", "bridge",
        "--label", "com.pinory.installation=" + installation, "--label", "com.pinory.owner=" + this.owner, entry.network], 20000);
      if (network.code !== 0 || network.timedOut) {
        await this.removeNetwork(entry).catch(error => console.warn("[Pinory] failed network startup cleanup", error));
        throw new RunnerUnavailableError("container", "无法创建项目网络：" + (network.timedOut ? "引擎超时" : network.stderr));
      }
      if (args[bridge] === "--network") args[bridge + 1] = entry.network;
      else args[bridge] = "--network=" + entry.network;
    }
    const created = await this.run(entry.runtime, ["create", "--name", entry.name,
      "--label", "com.pinory.installation=" + installation,
      "--label", "com.pinory.project=" + digest(entry.project),
      "--label", "com.pinory.owner=" + this.owner,
      ...args], 30000);
    if (created.code !== 0 || created.timedOut) {
      await this.removeResources(entry).catch(error => console.warn("[Pinory] failed startup cleanup", error));
      throw new RunnerUnavailableError("container", "无法创建项目环境：" + (created.timedOut ? "引擎超时" : created.stderr));
    }
    const started = await this.run(entry.runtime, ["start", entry.name], 15000);
    if (started.code !== 0 || started.timedOut) {
      await this.removeResources(entry).catch(error => console.warn("[Pinory] failed startup cleanup", error));
      throw new RunnerUnavailableError("container", "无法启动项目环境：" + (started.timedOut ? "引擎超时" : started.stderr));
    }
  }

  private async removeNetwork(entry: Entry): Promise<void> {
    if (!entry.network) return;
    const result = await this.run(entry.runtime, ["network", "rm", entry.network], 10000);
    if ((result.code !== 0 || result.timedOut) && !/no such network|network .* not found/i.test(result.stderr))
      throw new RunnerUnavailableError("container", "无法回收项目网络：" + (result.timedOut ? "引擎超时" : result.stderr));
  }

  private async removeResources(entry: Entry): Promise<void> {
    await removeContainer(entry.runtime, entry.name, this.run);
    await this.removeNetwork(entry);
  }

  private retain(entry: Entry, kind: ContainerLeaseKind): void {
    entry.active++;
    if (kind === "task") entry.activeTasks++;
  }

  private release(entry: Entry, kind: ContainerLeaseKind): void {
    entry.active = Math.max(0, entry.active - 1);
    if (kind === "task") entry.activeTasks = Math.max(0, entry.activeTasks - 1);
    if (entry.activeTasks === 0) {
      const waiters = entry.idleWaiters.splice(0);
      for (const resolveWaiter of waiters) resolveWaiter();
    }
  }

  /** Waits for the current generation to drain before replacing its boundary. */
  private waitForIdle(entry: Entry, signal?: AbortSignal): Promise<void> {
    if (entry.activeTasks === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        entry.idleWaiters = entry.idleWaiters.filter(waiter => waiter !== onIdle);
        signal?.removeEventListener("abort", onAbort);
        error ? reject(error) : resolve();
      };
      const onIdle = () => finish();
      const onAbort = () => finish(signal?.reason ?? new Error("任务已取消"));
      entry.idleWaiters.push(onIdle);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (entry.activeTasks === 0) onIdle();
    });
  }

  private async transition(entry: Entry): Promise<void> {
    try {
      await transitionProjectContainer(entry.project, async () => {
        await this.waitForIdle(entry);
        await this.retire(entry);
      });
    } finally {
      entry.transition = undefined;
      entry.transitionTarget = undefined;
    }
  }

  private retire(entry: Entry): Promise<void> {
    if (entry.retiring) return entry.retiring;
    entry.retiring = (async () => {
      await entry.ready.catch(() => {});
      await this.removeResources(entry);
      entry.releaseEngine();
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    })().catch(error => { entry.retiring = undefined; throw error; });
    return entry.retiring;
  }

  /** Called only by the listening server, which owns this installation's execution service. */
  async cleanupAbandoned(runtime: ContainerEngine): Promise<void> {
    await assertContainerEngineReady(runtime, this.run);
    const listed = await this.run(runtime, ["ps", "--all", "--filter", "label=com.pinory.installation=" + installation,
      "--format", '{{.ID}} {{.Label "com.pinory.owner"}}'], 10000);
    if (listed.code !== 0 || listed.timedOut) throw new RunnerUnavailableError("container", "无法检查遗留项目环境：" + listed.stderr);
    const ids = (listed.stdout ?? "").split(/\r?\n/).map(line => line.trim().split(/\s+/))
      .filter(([id, owner]) => id && /^[a-f0-9]{12,64}$/i.test(id) && owner !== this.owner).map(([id]) => id!);
    for (const id of ids) await removeContainer(runtime, id, this.run);
    const networks = await this.run(runtime, ["network", "ls", "--filter", "label=com.pinory.installation=" + installation, "--format", "{{.ID}} {{.Name}}"], 10000);
    if (networks.code !== 0 || networks.timedOut) throw new RunnerUnavailableError("container", "无法检查遗留项目网络：" + networks.stderr);
    const current = new Set([...this.entries.values()].map(entry => entry.network));
    for (const line of (networks.stdout ?? "").split(/\r?\n/)) {
      const [id, name] = line.trim().split(/\s+/);
      if (!id || !/^[a-f0-9]{12,64}$/i.test(id) || current.has(name)) continue;
      const state = await this.run(runtime, ["network", "inspect", "--format", "{{len .Containers}}", id], 5000);
      if (state.code !== 0 || state.stdout?.trim() !== "0") continue;
      const result = await this.run(runtime, ["network", "rm", id], 10000);
      if (result.code !== 0 || result.timedOut) throw new RunnerUnavailableError("container", "无法回收遗留项目网络：" + result.stderr);
    }
  }

  async closeProject(project: string): Promise<void> {
    const normalized = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
    await this.closeEntries([...this.entries.values()].filter(entry =>
      (process.platform === "win32" ? resolve(entry.project).toLowerCase() : resolve(entry.project)) === normalized));
  }
  async close(): Promise<void> { this.closed = true; await this.closeEntries([...this.entries.values()]); }
  private async closeEntries(entries: Entry[]): Promise<void> {
    const results = await Promise.allSettled(entries.map(entry => this.retire(entry)));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
  status() { return [...this.entries.values()].map(entry => ({ project: entry.project, name: entry.name, active: entry.active, activeTasks: entry.activeTasks })); }
}

const shared = globalThis as typeof globalThis & { __pinoryProjectContainers?: ProjectContainerPool };
export const projectContainers = shared.__pinoryProjectContainers ??= new ProjectContainerPool();

/** Report changed boundary fields without logging environment values or host paths. */
function boundaryChanges(before: string[], after: string[]): string {
  const fields = (args: string[]) => {
    const values = new Map<string, string[]>();
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      const flag = arg.startsWith("--") ? arg.split("=")[0]! : "镜像及启动方式";
      const value = arg.startsWith("--") && !arg.includes("=") && args[index + 1] && !args[index + 1]!.startsWith("--")
        ? args[++index]! : arg;
      values.set(flag, [...(values.get(flag) ?? []), value]);
    }
    return values;
  };
  const previous = fields(before), next = fields(after);
  const labels: Record<string, string> = { "--mount": "文件挂载或读写权限", "--network": "网络", "--dns": "DNS",
    "--memory": "内存上限", "--pids-limit": "进程上限", "--shm-size": "共享内存", "--user": "执行用户" };
  return [...new Set([...previous.keys(), ...next.keys()])]
    .filter(key => JSON.stringify(previous.get(key)) !== JSON.stringify(next.get(key)))
    .map(key => labels[key] ?? key).join("、");
}

function waitForQueue(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous;
  signal.throwIfAborted();
  return new Promise<void>((resolveQueue, reject) => {
    const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(signal.reason ?? new Error("任务已取消")); };
    signal.addEventListener("abort", onAbort, { once: true });
    previous.then(() => { signal.removeEventListener("abort", onAbort); resolveQueue(); }, error => {
      signal.removeEventListener("abort", onAbort); reject(error);
    });
  });
}

/** Executed by the managed Linux Node. Each task gets a kernel-enforced view
 * through bubblewrap; descendants inherit the same mount/network namespace. */
export const containerTaskSupervisor = [
  "const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path').posix,net=require('node:net');",
  "const [id]=process.argv.slice(1);if(!/^[a-f0-9-]{36}$/i.test(id))process.exit(126);const dir='/tmp/pinory-tasks';fs.mkdirSync(dir,{recursive:true});",
  "let child,ended=false,policy,header=Buffer.alloc(0),expected,frame=Buffer.alloc(0),args=[],seccompFd,resolv,seccompFile,shmDir;const file=dir+'/'+id+'.json',cancel=dir+'/'+id+'.cancel',done=dir+'/'+id+'.done';",
  "const kill=()=>{if(child?.pid)try{process.kill(-child.pid,'SIGKILL')}catch{}};",
  "const finish=code=>{if(ended)return;ended=true;kill();try{fs.writeFileSync(done,'')}catch{}for(const f of [file,cancel,resolv,seccompFile])if(f)try{fs.unlinkSync(f)}catch{}if(shmDir)try{fs.rmSync(shmDir,{recursive:true,force:true})}catch{}process.exit(code)};",
  "process.on('SIGTERM',()=>finish(143));process.on('SIGINT',()=>finish(130));",
  "const safe=p=>typeof p==='string'&&p.startsWith('/')&&!p.includes('\\0')&&!p.split('/').some(x=>x==='..'||x==='.'),validEnv=env=>env&&typeof env==='object'&&!Array.isArray(env)&&Object.entries(env).every(([k,v])=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)&&typeof v==='string'&&!v.includes('\\0'));",
  "function acceptPolicy(){try{policy=JSON.parse(frame.toString('utf8'));if(!policy||policy.version!==1||typeof policy.executable!=='string'||!Array.isArray(policy.arguments)||!Array.isArray(policy.mounts)||!Array.isArray(policy.hiddenPaths)||!validEnv(policy.env)||typeof policy.seccompProgram!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(policy.seccompProgram)||!safe(policy.cwd)||!policy.mounts.every(m=>m&&safe(m.target)&&safe(m.source)&&(m.access==='read'||m.access==='write'))||!policy.hiddenPaths.every(safe)||!['allow','deny'].includes(policy.network)||!Array.isArray(policy.dnsServers)||!policy.dnsServers.every(net.isIP))throw Error()}catch{process.stderr.write('Invalid Supervisor policy\\n');process.exit(126)}}",
  "function configure(){seccompFile=dir+'/'+id+'.seccomp';fs.writeFileSync(seccompFile,Buffer.from(policy.seccompProgram,'base64'),{mode:0o600});seccompFd=fs.openSync(seccompFile,'r');args=['--die-with-parent','--new-session','--unshare-all','--uid','65532','--gid','65532','--cap-drop','ALL','--seccomp','3','--ro-bind','/','/','--proc','/proc','--dev','/dev'];resolv=dir+'/'+id+'.resolv';if(policy.network==='allow'&&policy.dnsServers.length){fs.writeFileSync(resolv,policy.dnsServers.map(server=>'nameserver '+server).join('\\n')+'\\n',{mode:0o600});args.push('--ro-bind',resolv,'/etc/resolv.conf')}if(policy.network==='allow')args.push('--share-net');args.push('--tmpfs','/tmp');const mounts=policy.mounts,dynamicRoots=['/pinory/packages','/pinory/data','/pinory/shared'];for(const root of dynamicRoots)args.push('--tmpfs',root);const deferred=policy.hiddenPaths.filter(p=>mounts.some(m=>(m.target!==p&&(m.target.startsWith(p+'/')||p.startsWith(m.target+'/')))||m.source===p||m.source.startsWith(p+'/'))),top=policy.hiddenPaths.filter(p=>!deferred.includes(p));const bind=m=>{const parents=[];for(let p=path.dirname(m.target);p!=='/'&&!fs.existsSync(p);p=path.dirname(p))parents.push(p);for(const p of parents.reverse())args.push('--dir',p);if(fs.statSync(m.source).isDirectory())args.push('--dir',m.target);args.push(m.access==='write'?'--bind':'--ro-bind',m.source,m.target)};for(const m of mounts.filter(item=>item.target==='/workspace'))bind(m);for(const p of top){if(!fs.existsSync(p))args.push('--dir',p);args.push('--tmpfs',p)}for(const m of mounts.filter(item=>item.target!=='/workspace').sort((a,b)=>a.target.length-b.target.length))bind(m);for(const p of deferred){if(!fs.existsSync(p))args.push('--dir',p);args.push('--tmpfs',p)}for(const m of mounts.filter(item=>deferred.some(p=>item.target.startsWith(p+'/'))))bind(m);args.push('--chdir',policy.cwd);let executable=policy.executable,arguments_=policy.arguments;if(Number.isSafeInteger(policy.maxProcesses)&&policy.maxProcesses>0){executable='/bin/bash';arguments_=['-c','ulimit -u '+Math.max(1,Math.floor(policy.maxProcesses))+'; exec \\\"$@\\\"','pinory-task',policy.executable,...policy.arguments]}args.push('--',executable,...arguments_)}",
  "function launch(initial){try{configure();child=cp.spawn('/usr/bin/bwrap',args,{detached:true,stdio:['pipe','inherit','inherit',seccompFd],env:policy.env});fs.closeSync(seccompFd);seccompFd=undefined;fs.writeFileSync(file,JSON.stringify({pid:child.pid,supervisor:process.pid}));if(fs.existsSync(cancel))return finish(143);child.once('error',e=>{process.stderr.write(e.message+'\\n');finish(127)});child.once('exit',(code,signal)=>finish(code??(signal?128:1)));if(initial.length)child.stdin.write(initial)}catch(e){if(seccompFd!==undefined)try{fs.closeSync(seccompFd)}catch{}process.stderr.write(String(e&&e.message||e)+'\\n');finish(127)}}",
  "process.stdin.on('data',chunk=>{try{if(policy){if(child&&!child.stdin.destroyed)child.stdin.write(chunk);return}header=Buffer.concat([header,chunk]);if(expected===undefined){const split=header.indexOf(10);if(split<1){if(header.length>20)throw Error('Invalid Supervisor frame header');return}const text=header.subarray(0,split).toString('ascii');if(!/^[0-9]{1,8}$/.test(text))throw Error('Invalid Supervisor frame header');expected=Number(text);if(expected<2||expected>16777216)throw Error('Invalid Supervisor frame size');header=header.subarray(split+1)}if(header.length<expected)return;frame=header.subarray(0,expected);const rest=header.subarray(expected);header=Buffer.alloc(0);acceptPolicy();launch(rest)}catch(error){process.stderr.write(String(error&&error.message||error)+'\\n');finish(126)}});process.stdin.on('end',()=>{if(!policy){process.stderr.write('Incomplete Supervisor request frame\\n');return finish(126)}if(child&&!child.stdin.destroyed)child.stdin.end()});process.stdin.resume();"
].join("") + "const configureBase=configure;configure=()=>{configureBase();const shmRoot='/dev/shm/pinory-tasks';fs.mkdirSync(shmRoot,{recursive:true,mode:0o1777});fs.chmodSync(shmRoot,0o1777);shmDir=shmRoot+'/'+id;fs.mkdirSync(shmDir,{mode:0o700});fs.chmodSync(shmDir,0o700);args.splice(args.indexOf('--dev')+2,0,'--bind',shmDir,'/dev/shm')};"
  + "const configureHostRoot=configure;configure=()=>{configureHostRoot();if(process.getuid?.()===0){const next=[];for(let i=0;i<args.length;i++){const value=args[i];if(value==='--unshare-all'||value==='--share-net')continue;if(value==='--uid'||value==='--gid'){i++;continue}next.push(value)}args.splice(0,args.length,...next);args.splice(2,0,'--unshare-pid','--unshare-ipc','--unshare-uts',...(policy.network==='deny'?['--unshare-net']:[]));const separator=args.indexOf('--');args.splice(separator,0,'--cap-add','CAP_SETPCAP');args.splice(separator+3,0,'/usr/bin/setpriv','--bounding-set=-all','--inh-caps=-all','--ambient-caps=-all','--')}};";

export const containerTaskCleanup = [
  "const fs=require('node:fs'),id=process.argv[1],dir='/tmp/pinory-tasks',shm='/dev/shm/pinory-tasks/'+id;fs.mkdirSync(dir,{recursive:true});const file=dir+'/'+id+'.json',cancel=dir+'/'+id+'.cancel',done=dir+'/'+id+'.done';if(fs.existsSync(done)){for(const f of [file,cancel,done])try{fs.unlinkSync(f)}catch(e){if(e.code!=='ENOENT')throw e}try{fs.rmSync(shm,{recursive:true,force:true})}catch{}process.exit(0)}fs.writeFileSync(cancel,'');",
  "let p;try{p=JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code==='ENOENT')process.exit(0);throw e}",
  "if(!Number.isInteger(p.pid)||p.pid<2||!Number.isInteger(p.supervisor)||p.supervisor<2)throw Error('Invalid task process');try{process.kill(p.supervisor,'SIGTERM')}catch(e){if(e.code!=='ESRCH')throw e}",
  "const wait=new Int32Array(new SharedArrayBuffer(4)),deadline=Date.now()+2000;while(!fs.existsSync(done)&&Date.now()<deadline)Atomics.wait(wait,0,0,20);if(!fs.existsSync(done)){try{process.kill(-p.pid,'SIGKILL')}catch(e){if(e.code!=='ESRCH')throw e}try{process.kill(p.supervisor,'SIGKILL')}catch(e){if(e.code!=='ESRCH')throw e}}",
  "for(const f of [file,cancel,done])try{fs.unlinkSync(f)}catch(e){if(e.code!=='ENOENT')throw e}try{fs.rmSync(shm,{recursive:true,force:true})}catch{}"
].join("");
