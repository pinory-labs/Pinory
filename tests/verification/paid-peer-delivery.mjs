import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import testnet from 'hyperdht/testnet.js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { MarketCache } from '../../app/core/platform/market-cache.ts';
import { MarketPeers } from '../../app/core/platform/market-peers.ts';

const hash = data => createHash('sha256').update(data).digest('hex');

export async function verifyPaidDelivery({ accounts, sourceId, project, home, software, t }) {
  const { accountId, market } = await accounts.source(sourceId);
  const request = (path, body) => accounts.request({ sourceId, scope:'market:download', path,
    method:body ? 'POST' : 'GET', body }, project);
  const network = await testnet(3);
  const caches = [], peers = [];
  try {
    for (const name of ['uploader', 'buyer', 'other-device']) {
      const cache = new MarketCache(join(home, name));
      caches.push(cache);
      peers.push(new MarketPeers(cache, {bootstrap:network.bootstrap, host:'127.0.0.1', firewalled:false}));
    }
    const [uploader, buyer, otherDevice] = peers;
    caches[1].set(true, 128 * 1024 * 1024); // Download only.
    const ticket = host => request(`/packages/${software.id}/download-ticket`, {releaseId:software.releaseId, receiver:host.receiver});
    const [seed, download] = await Promise.all([ticket(uploader), ticket(buyer)]);
    assert.ok(seed.peerGrant && download.peerGrant);
    const keys = createRemoteJWKSet(new URL('/.well-known/pinory-market-jwks.json', market.url));
    const {payload} = await jwtVerify(download.signature, keys, {issuer:market.url, audience:'pinory-package', algorithms:['EdDSA'], typ:'pinory-artifact+jwt'});
    assert.equal(payload.package_id, software.id);
    assert.equal(seed.sha256, payload.sha256);
    const artifact = {size:Number(payload.size_bytes), digest:payload.sha256, chunks:payload.chunks};
    assert.ok(artifact.size >= 8 * 1024 * 1024 && artifact.chunks.length >= 8);
    const signal = AbortSignal.timeout(45000);
    const token = await accounts.destinationToken(accountId, market.resource, 'market:download licensing:read', project);
    const origin = tx => async (start,end) => {
      const response = await fetch(`${market.resource}/transfers/${tx}/content?start=${start}&end=${end}`, {
        headers:{authorization:'Bearer '+token}, redirect:'error', signal
      });
      assert.equal(response.status,206);
      return response.body;
    };
    const verify = async path => assert.equal(hash(await readFile(path)), artifact.digest);
    await caches[0].use(artifact, signal, origin(seed.transfer), verify);
    const {lease} = await request(`/transfers/${seed.transfer}/receipt`, {sha256:artifact.digest, installed:false, seed:true});
    assert.ok(lease);
    uploader.remember({market:market.url, release:software.releaseId, digest:artifact.digest, lease},'standalone');
    await uploader.pulse();
    const {nodes} = await request(`/transfers/${download.transfer}/peers`);
    assert.deepEqual(nodes,[uploader.receiver]);
    for (const [host, grant] of [[otherDevice, download.peerGrant], [buyer, '']]) {
      const refused = await host.chunk(nodes[0], 0, grant, signal).catch(() => null);
      assert.ok(!refused?.length, 'device without its own grant received archive bytes');
    }
    let peerBytes = 0;
    await caches[1].use(artifact, signal, origin(download.transfer), verify, {
      available:() => true,
      read:async (index,s) => {
        const bytes = await buyer.chunk(nodes[0], index, download.peerGrant, s);
        assert.equal(hash(bytes), artifact.chunks[index]);
        peerBytes += bytes.length;
        return bytes;
      }
    });
    assert.ok(peerBytes > 0, 'official origin alone must not pass this test');
    t.diagnostic(`Paid purchase: ${peerBytes} of ${artifact.size} verified ZIP bytes came from the other host.`);
  } finally {
    try { await Promise.all(peers.map(peer => peer.close())); }
    finally { await network.destroy(); await Promise.all(caches.map(cache => cache.close())); }
  }
}
