import test from 'node:test';
import assert from 'node:assert/strict';
import { LinuxFileProtocols, validateSource, nativeSourceChild } from './file-protocol.ts';
const source = { id:'8615f709-fd7c-4a05-ac72-7064c29935ff',revision:1,url:'https://files.example.test/root/',access:'read' as const };
test('protocol source identities, transport and secrets have one validated boundary',()=>{
  validateSource(source);
  for(const value of [{...source,id:'name'},{...source,revision:0},{...source,url:'file:///etc'},
    {...source,url:'https://name:secret@files.example.test/'},{...source,url:'https://files.example.test/#secret'},
    {...source,url:'http://files.example.test/'},{...source,credentialRef:''}])assert.throws(()=>validateSource(value));
  validateSource({...source,url:'http://127.0.0.1:8080/'});
  validateSource({...source,url:'http://files.example.test/'},true);
  validateSource({...source,url:'smb://nas.example.test/reports/'});
  assert.throws(()=>validateSource({...source,url:'smb://nas.example.test/'}));
});
test('native source paths stay in their root and connections remain lazy',async()=>{
  assert.equal(nativeSourceChild('/mount/source','reports/result.csv'),'/mount/source/reports/result.csv');
  for(const path of ['../other','/etc/passwd','a\\b','a\0b'])assert.throws(()=>nativeSourceChild('/mount/source',path));
  const protocols=new LinuxFileProtocols();assert.deepEqual(protocols.resourceCounts,{mounts:0,publishers:0,owners:0});
  await protocols.close();await assert.rejects(protocols.acquire(source,{stop:async()=>{}}),{code:'SOURCE_CLOSED'});
});
