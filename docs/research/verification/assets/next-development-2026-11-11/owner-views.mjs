import { mkdirSync, writeFileSync, openSync, closeSync, readFileSync, readdirSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
const root = '/run/pinory-owner-views', target = '/tmp/sources', children = [];
const run = (name, args) => execFileSync(name, args, { stdio: ['ignore','pipe','pipe'] });
const wait = async (condition, label, ms = 6000) => {
  const deadline = Date.now() + ms;
  while (!condition()) { if (Date.now() >= deadline) throw new Error('Timed out: ' + label); await new Promise(done => setTimeout(done, 20)); }
};
const shell = [
  'echo READY',
  'read -r go',
  'if test -f /sources/source/origin.txt; then echo VISIBLE=yes; else echo VISIBLE=no; fi',
  'if (printf changed > /sources/source/check-$1.txt) 2>/dev/null; then echo WRITE=allowed; else echo WRITE=denied; fi',
  'if test -e /run/pinory-owner-views/write/source/origin.txt; then echo FOREIGN_VISIBLE=yes; else echo FOREIGN_VISIBLE=no; fi',
  'if test -e /proc/self/fd/4; then echo SOURCE_FD_LEAK=yes; else echo SOURCE_FD_LEAK=no; fi',
  'if test "$1" = read; then',
  '  exec 5< /sources/source/origin.txt',
  '  echo HANDLE_READY',
  '  read -r revoke',
  '  if test -f /sources/source/origin.txt; then echo AFTER_REVOKE_LOOKUP=visible; else echo AFTER_REVOKE_LOOKUP=missing; fi',
  '  IFS= read -r saved <&5 || true',
  '  echo AFTER_REVOKE_HANDLE=$saved',
  'fi',
  'echo COMPLETE',
  'read -r hold'
].join(String.fromCharCode(10)).replaceAll('/sources', target);
const shellPids = marker => readdirSync('/proc').filter(id => /^[0-9]+$/.test(id)).filter(id => {
  try { const args = readFileSync('/proc/' + id + '/cmdline', 'utf8').split(String.fromCharCode(0)); return args[0] === '/bin/bash' && args.includes(marker); }
  catch { return false; }
});
const close = async child => {
  if (child.code !== undefined) return;
  child.process.kill('SIGTERM');
  try { await wait(() => child.code !== undefined, child.mode + ' exit', 3000); }
  catch (error) { child.process.kill('SIGKILL'); await wait(() => child.code !== undefined, child.mode + ' forced exit'); throw error; }
};
try {
  mkdirSync(root, { recursive: true }); run('mount', ['-t','tmpfs','-o','size=4m,nosuid,nodev','tmpfs',root]);
  run('mount', ['--make-rshared',root]);
  mkdirSync(root + '/backing'); writeFileSync(root + '/backing/origin.txt','original');
  // Prepare the read-only mount before publishing it into a live owner view.
  mkdirSync(root + '/read-only-stage'); run('mount',['--bind',root + '/backing',root + '/read-only-stage']);
  run('mount',['-o','remount,bind,ro',root + '/read-only-stage']);
  for (const mode of ['read','write','hidden']) {
    const path = root + '/' + mode; mkdirSync(path); mkdirSync(path + '/source');
    run('mount', ['--bind',path,path]); run('mount', ['--make-rshared',path]);
    const filter = openSync('/probe/owner-views.bpf','r'), view = openSync(path,'r');
    const child = { mode, output: '', code: undefined };
    child.process = spawn('/usr/bin/bwrap', ['--die-with-parent','--new-session','--unshare-pid','--unshare-ipc','--unshare-uts','--unshare-net',
      '--cap-drop','ALL','--cap-add','CAP_SETPCAP','--seccomp','3','--ro-bind','/','/','--proc','/proc','--dev','/dev',
      '--tmpfs','/tmp','--tmpfs',root,'--dir',target,'--ro-bind-fd','4',target,'--',
      '/usr/bin/setpriv','--bounding-set=-all','--inh-caps=-all','--ambient-caps=-all','--','/bin/bash','-c',shell,'pinory-probe-' + mode,mode],
      { stdio: ['pipe','pipe','inherit',filter,view] });
    closeSync(filter); closeSync(view); children.push(child);
    child.process.stdout.on('data', chunk => { child.output += chunk.toString(); });
    child.process.on('exit',(code,signal) => { child.code = {code,signal}; });
    child.process.on('error', error => { child.code = {error:String(error)}; });
  }
  await wait(() => children.every(child => child.output.includes('READY')), 'all namespace views ready');
  for (const mode of ['read','write']) {
    const path = root + '/' + mode + '/source';
    run('mount',['--bind',root + (mode === 'read' ? '/read-only-stage' : '/backing'),path]);
  }
  for (const child of children) child.process.stdin.write('go' + String.fromCharCode(10));
  await wait(() => children.every(child => child.output.includes(child.mode === 'read' ? 'HANDLE_READY' : 'COMPLETE')), 'initial access');
  const read = children[0], write = children[1], hidden = children[2];
  if (!read.output.includes('VISIBLE=yes') || !read.output.includes('WRITE=denied')) throw new Error('Read-only source is not enforced');
  if (!write.output.includes('VISIBLE=yes') || !write.output.includes('WRITE=allowed')) throw new Error('Writable source is unavailable');
  if (!hidden.output.includes('VISIBLE=no') || !hidden.output.includes('WRITE=denied')) throw new Error('Unauthorized source leaked');
  if (children.some(child => !child.output.includes('FOREIGN_VISIBLE=no') || !child.output.includes('SOURCE_FD_LEAK=no'))) throw new Error('A hidden source or descriptor leaked');
  const before = shellPids('pinory-probe-read'); if (before.length !== 1) throw new Error('Read owner was not running');
  // A normal unmount correctly reports EBUSY with this deliberately open fd.
  run('umount',['-l',root + '/read/source']); read.process.stdin.write('revoke' + String.fromCharCode(10));
  await wait(() => read.output.includes('COMPLETE'),'post-unmount state');
  if (!read.output.includes('AFTER_REVOKE_LOOKUP=missing') || !read.output.includes('AFTER_REVOKE_HANDLE=original')) throw new Error('Unexpected open-handle revocation behavior');
  await close(read); await wait(() => shellPids('pinory-probe-read').length === 0,'read owner process reap');
  if (write.code !== undefined || shellPids('pinory-probe-write').length !== 1) throw new Error('Revocation killed an unrelated owner');
  console.log(JSON.stringify({ nativeViews:true, productionSeccomp:true, consumedBindFd:true, readOnly:true, write:true, hidden:true,
    lateMount:true, lazyUnmountRemovesLookup:true, openHandleSurvivesUnmount:true, revokeRequiresOwnerStop:true, revokedOwnerReaped:true, unrelatedOwnerAlive:true,
    views:children.map(({mode,output})=>({mode,output})) },null,2));
} finally { await Promise.all(children.map(close)); }
