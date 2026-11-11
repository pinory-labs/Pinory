import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { promisify } from 'node:util';
const execute = promisify(execFile);

/** Test-only OS snapshot, restricted to the spawned verification process tree. */
export async function processTreeResources(rootPid) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) throw new Error('Invalid verification PID');
  if (process.platform === 'win32') {
    // CIM is needed only for parent links. Read memory/CPU/handles directly
    // for this tree, rather than asking WMI for every process's counters.
    const script = '$rows=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId); $ids=[System.Collections.Generic.HashSet[int]]::new(); [void]$ids.Add(' + rootPid + '); do { $changed=$false; foreach($row in $rows) { if($ids.Contains([int]$row.ParentProcessId) -and $ids.Add([int]$row.ProcessId)) { $changed=$true } } } while($changed); $samples=@(foreach($row in $rows) { if(-not $ids.Contains([int]$row.ProcessId)) { continue }; try { $p=[System.Diagnostics.Process]::GetProcessById([int]$row.ProcessId); try { if(-not $p.HasExited) { [pscustomobject]@{ProcessId=$row.ProcessId;ParentProcessId=$row.ParentProcessId;Name=$p.ProcessName+".exe";WorkingSetSize=$p.WorkingSet64;HandleCount=$p.HandleCount;KernelModeTime=$p.PrivilegedProcessorTime.Ticks;UserModeTime=$p.UserProcessorTime.Ticks} } } finally { $p.Dispose() } } catch [System.ArgumentException] { } }); ConvertTo-Json -InputObject $samples -Compress';
    const result = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 });
    const rows = result.stdout.trim() ? JSON.parse(result.stdout) : [];
    return (Array.isArray(rows) ? rows : [rows]).map(row => ({ pid: row.ProcessId, parentPid: row.ParentProcessId, image: row.Name,
      rssBytes: Number(row.WorkingSetSize), handles: Number(row.HandleCount), cpuMicros: (Number(row.KernelModeTime) + Number(row.UserModeTime)) / 10 }));
  }
  const result = await execute('ps', ['-eo', 'pid=,ppid=,rss=,comm='], { timeout: 10000 });
  const rows = result.stdout.trim().split(String.fromCharCode(10)).filter(Boolean).map(line => {
    const [pid, parentPid, rssKiB, ...image] = line.trim().split(' ').filter(Boolean);
    return { pid: Number(pid), parentPid: Number(parentPid), rssBytes: Number(rssKiB) * 1024, image: image.join(' ') };
  });
  const ids = new Set([rootPid]); let changed;
  do { changed = false; for (const row of rows) if (ids.has(row.parentPid) && !ids.has(row.pid)) { ids.add(row.pid); changed = true; } } while (changed);
  const tree = rows.filter(row => ids.has(row.pid));
  if (process.platform === 'linux') {
    const ticks = Number((await execute('getconf', ['CLK_TCK'], { timeout: 5000 })).stdout.trim());
    for (const row of tree) {
      try {
        row.handles = (await readdir('/proc/' + row.pid + '/fd')).length;
        const stat = await readFile('/proc/' + row.pid + '/stat', 'utf8'), fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(' ');
        row.cpuMicros = (Number(fields[11]) + Number(fields[12])) * 1e6 / ticks;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return tree;
}

/** Inspector is enabled only on the isolated verification child and loopback. */
export async function runtimeResourceProbe(url) {
  const socket = new WebSocket(url); let sequence = 0; const pending = new Map();
  await new Promise((resolve, reject) => {
    let finished = false;
    const finish = error => {
      if (finished) return; finished = true; clearTimeout(timer);
      socket.removeEventListener('open', opened); socket.removeEventListener('error', failed); socket.removeEventListener('close', failed);
      if (error) { try { socket.close(); } catch {} reject(error); } else resolve();
    };
    const opened = () => finish(), failed = () => finish(new Error('Verification inspector connection failed'));
    const timer = setTimeout(() => finish(new Error('Verification inspector connection timed out')), 5000);
    socket.addEventListener('open', opened, { once: true }); socket.addEventListener('error', failed, { once: true }); socket.addEventListener('close', failed, { once: true });
  });
  const close = () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Verification inspector closed')); } pending.clear(); };
  socket.addEventListener('close', close);
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data), entry = pending.get(message.id); if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error || message.result?.exceptionDetails) entry.reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
    else entry.resolve(message.result.result.value);
  });
  return {
    async snapshot() {
      const value = await new Promise((resolve, reject) => {
        const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error('Verification inspector timed out')); }, 5000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: 'JSON.stringify({memory:process.memoryUsage(),cpu:process.cpuUsage(),resources:process.getActiveResourcesInfo()})', returnByValue: true } }));
      });
      return JSON.parse(value);
    },
    close() { close(); socket.close(); }
  };
}
