import test from 'node:test';
import assert from 'node:assert/strict';
import { fileServerAddress } from './file-server-address.ts';

test('server addresses share one protocol-neutral metadata contract', () => {
  assert.deepEqual(fileServerAddress('smb://nas.example.test:1445/Reports/Annual%20reports'), {
    url: 'smb://nas.example.test:1445/Reports/Annual%20reports/', protocol: 'smb', label: 'SMB',
    host: 'nas.example.test', port: 1445, root: 'Reports/Annual reports'
  });
  assert.equal(fileServerAddress('https://files.example.test/').protocol, 'webdav');
  assert.equal(fileServerAddress('http://127.0.0.1:8080/reports').url, 'http://127.0.0.1:8080/reports/');
  assert.equal(fileServerAddress('smb://[::1]/share/').host, '::1');
  assert.deepEqual(fileServerAddress('sftp://NAS.example.test:22'), {
    url: 'sftp://nas.example.test/', protocol: 'sftp', label: 'SFTP', host: 'nas.example.test', port: 22, root: '',
  });
  assert.equal(fileServerAddress('sftp://[::1]:2222/').port, 2222);
});

test('server metadata rejects secrets, ambiguous paths and unsupported protocols without probing', () => {
  for (const input of ['smb://nas.example.test/', 'smb://user:secret@nas.example.test/share',
    'smb://nas.example.test/share?token=secret', 'smb://nas.example.test/share#secret',
    'smb://nas.example.test/share/%2fetc', 'smb://nas.example.test/share/%5cother',
    'smb://nas.example.test/share/%2e%2e', 'smb://nas.example.test:65536/share',
    'smb://nas.example.test/share/%00', 'smb://nas.example.test/share/a b',
    'file:///etc', 'sftp://nas.example.test/share']) assert.throws(() => fileServerAddress(input), input);
});
