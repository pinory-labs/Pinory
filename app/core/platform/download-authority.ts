import { controlPlane } from '../control-plane/index.ts';
import { officialIssuer } from './installation.ts';

// The key is a policy namespace, never a credential. Delegated accounts and
// individual users on a managed host cannot become its cache administrator.
export function downloadAuthority(): string | undefined {
  const { database, identity } = controlPlane();
  const host = database.sql.prepare("SELECT json_extract(summary,'$.issuer') issuer, json_extract(summary,'$.clientId') client FROM platform_host_connection WHERE id='host'").get();
  if (host) return host.client && host.issuer ? JSON.stringify(['managed',host.issuer,host.client]) : undefined;
  const binding = identity.binding();
  if (!binding || binding.issuer !== officialIssuer) return;
  const row = database.sql.prepare(`SELECT 1 FROM platform_accounts WHERE issuer=? AND json_extract(summary,'$.subject')=?
    AND coalesce(json_extract(summary,'$.ownerId'),'local')='local' AND json_extract(summary,'$.state')='connected'`).get(officialIssuer,binding.subject);
  return row ? JSON.stringify(['personal',officialIssuer,binding.subject]) : undefined;
}
