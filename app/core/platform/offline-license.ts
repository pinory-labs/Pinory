import { createHash, generateKeyPairSync } from 'node:crypto';
import { calculateJwkThumbprint, createLocalJWKSet, importPKCS8, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { controlPlane } from '../control-plane/index.ts';
import { hostStateDir } from '../paths.ts';
import { PlatformCredentials } from './credentials.ts';

const publicKey = z.object({ kty: z.literal('OKP'), crv: z.literal('Ed25519'), x: z.string().regex(/^[\w-]{43}$/) });
const keySet = z.object({ keys: z.array(publicKey.extend({ kid: z.string().min(1).max(200) })).min(1).max(64) });
const activation = z.object({ deviceId: z.uuid(), token: z.string().max(32768) });
type Device = { privateKey: string; publicKey: z.infer<typeof publicKey> };
type LicenseScope = { accountId: string; subject: string; issuer: string; productId: string; version: string; marketUrl?: string };
const keyFor = (scope: LicenseScope) => createHash('sha256').update(JSON.stringify([
  scope.accountId, scope.subject, scope.issuer, scope.productId, scope.version,
])).digest('hex');

export class LocalProductLicenses {
  private readonly db = controlPlane().database;

  private device(create: boolean): Device | undefined {
    const existing = () => this.db.sql.prepare('SELECT secret FROM platform_device_identity WHERE id=1').get();
    if (!create && !existing()) return undefined;
    const vault = new PlatformCredentials(this.db, hostStateDir);
    return this.db.transaction(() => {
      const row = existing();
      if (row) return vault.decode<Device>(String(row.secret), 'offline-device');
      if (!create) return undefined;
      const pair = generateKeyPairSync('ed25519');
      const device = {
        privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
        publicKey: publicKey.parse(pair.publicKey.export({ format: 'jwk' })),
      };
      this.db.sql.prepare('INSERT INTO platform_device_identity(id,secret) VALUES(1,?)')
        .run(vault.encrypt(JSON.stringify(device), 'offline-device'));
      return device;
    });
  }

  async read(scope: LicenseScope) {
    const row = this.db.sql.prepare('SELECT certificate,keys FROM platform_local_licenses WHERE id=?').get(keyFor(scope));
    if (!row) return undefined;
    try {
      const device = this.device(false);
      if (!device) return undefined;
      return await this.verify(scope, device, String(row.certificate), String(row.keys));
    } catch { return undefined; }
  }

  async activate(scope: LicenseScope, request: (body: unknown) => Promise<unknown>, signal?: AbortSignal) {
    const device = this.device(true)!;
    const key = await importPKCS8(device.privateKey, 'EdDSA');
    const proof = await new SignJWT({ product_id: scope.productId, version: scope.version })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'pinory-device-proof+jwt' })
      .setSubject(scope.subject).setAudience(scope.issuer + '/api/v1').setIssuedAt().setExpirationTime('60s').sign(key);
    const result = activation.parse(await request({
      productId: scope.productId, version: scope.version, label: 'Pinory · ' + controlPlane().identity.instanceId.slice(0, 8),
      key: device.publicKey, proof,
    }));
    const response = await fetch(scope.issuer + '/.well-known/pinory-licensing-jwks.json', {
      redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error('无法获取授权签名公钥'); }
    const keys = JSON.stringify({ ...keySet.parse(await response.json()), marketUrl: scope.marketUrl });
    const verified = await this.verify(scope, device, result.token, keys);
    if (verified.deviceId !== result.deviceId) throw new Error('激活设备不匹配');
    this.db.sql.prepare(`INSERT INTO platform_local_licenses VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET certificate=excluded.certificate,keys=excluded.keys`)
      .run(keyFor(scope), scope.accountId, scope.subject, scope.productId, result.token, keys);
    return verified;
  }

  remove(scope: LicenseScope) {
    this.db.sql.prepare('DELETE FROM platform_local_licenses WHERE account_id=? AND subject=? AND product_id=?')
      .run(scope.accountId, scope.subject, scope.productId);
  }

  private async verify(scope: LicenseScope, device: Device, certificate: string, keysJson: string) {
    const stored = JSON.parse(keysJson);
    // Older certificates have issuer, product and version bindings but no saved storefront URL.
    if (scope.marketUrl && stored.marketUrl && stored.marketUrl !== scope.marketUrl) throw new Error('本地许可所属商城不匹配');
    const keys = createLocalJWKSet(keySet.parse(stored));
    const { payload } = await jwtVerify(certificate, keys, {
      algorithms: ['EdDSA'], typ: 'pinory-offline-license+jwt', issuer: scope.issuer,
      audience: 'app:' + scope.productId, subject: scope.subject, requiredClaims: ['iat'],
    });
    const claims = z.object({
      device_id: z.uuid(), device_key: z.string(), product_id: z.string(), version: z.string(),
      capabilities: z.array(z.string()), exp: z.number().optional(),
    }).parse(payload);
    if (claims.product_id !== scope.productId || claims.version !== scope.version ||
        claims.device_key !== await calculateJwkThumbprint(device.publicKey)) throw new Error('本地授权与设备或版本不匹配');
    // The extension gets the decision. The on-disk certificate and private key
    // stay inside Core and are not handed to the calling code.
    return {
      allowed: true as const, delivery: 'offline' as const, productId: scope.productId, version: scope.version,
      capabilities: claims.capabilities, deviceId: claims.device_id,
      expiresAt: claims.exp === undefined ? null : new Date(claims.exp * 1000).toISOString(),
    };
  }
}
