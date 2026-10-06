import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { windowsJobHashes, windowsJobSourceHash } from '../app/core/security/windows-job-artifacts.ts';
const digest = value => createHash('sha256').update(value).digest('hex');
assert.equal(digest(readFileSync(new URL('../native/windows-job.c', import.meta.url))), windowsJobSourceHash, 'C source changed; rebuild the Windows supervisors');
for (const [arch, machine] of [['x64', 0x8664], ['arm64', 0xaa64]]) {
  const path = fileURLToPath(new URL(`../resources/security/win32-${arch}/supervisor.exe`, import.meta.url));
  const data = readFileSync(path);
  assert.equal(digest(data), windowsJobHashes[arch], `Supervisor digest mismatch: ${arch}`);
  assert.equal(data.readUInt16LE(0), 0x5a4d);
  const pe = data.readUInt32LE(0x3c);
  assert.equal(data.readUInt32LE(pe), 0x4550);
  assert.equal(data.readUInt16LE(pe + 4), machine);
  console.log(`${arch}: verified ${data.length} bytes`);
}
