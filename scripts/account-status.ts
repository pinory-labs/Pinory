import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { controlDatabaseFile } from '../app/core/control-plane/index.ts';
import { activePersonalIssuer, installation } from '../app/core/platform/installation.ts';

// Inspection must work with a stopped host and must never initialize or migrate it.
function inspect() {
  const base = {database: controlDatabaseFile, edition: installation.commercial ? 'commercial' : 'community'};
  if (!existsSync(controlDatabaseFile)) return {...base, mode: 'uninitialized', linked: false};
  const db = new DatabaseSync(controlDatabaseFile, {readOnly: true});
  try {
    db.exec('BEGIN');
    const host=db.prepare("SELECT json_extract(summary,'$.issuer') issuer FROM platform_host_connection WHERE id='host'").get();
    if (host) return {...base, mode:'managed', issuer:host.issuer, linked:true};
    const owner=db.prepare('SELECT username,credential IS NOT NULL initialized FROM local_owner LIMIT 1').get();
    const saved=db.prepare("SELECT value FROM metadata WHERE key='owner_online_identity'").get();
    const binding = saved && JSON.parse(String(saved.value));
    return {...base, mode:owner?.initialized?'local':'uninitialized', ...(owner?.initialized?{username:owner.username}:{}), linked:!!activePersonalIssuer(binding), ...(binding && {issuer:binding.issuer})};
  } finally {db.close();}
}
const state=inspect();
if(process.argv.includes('--json')) console.log(JSON.stringify(state));
else for(const [name,value] of Object.entries(state)) console.log(`${name}: ${value}`);
