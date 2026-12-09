import type { DatabaseSync } from 'node:sqlite';

// The local owner's private Bots predate managed mode and belong to the machine.
export function managedBotDrain(sql:DatabaseSync,owner:string,now=Date.now()) {
  const pending=sql.prepare(`SELECT count(*) AS n FROM bot_runs r JOIN bots b ON b.id=r.bot_id
    WHERE b.owner_id<>? AND (r.status IN ('queued','running') OR r.usage_pending=1)`).get(owner);
  const until=sql.prepare(`SELECT max(deadline) AS deadline FROM (
    SELECT max(outputs_expire_at) AS deadline FROM bot_runs r JOIN bots b ON b.id=r.bot_id
      WHERE b.owner_id<>? AND outputs_pending=1 AND outputs_expire_at>?
    UNION ALL SELECT max(expires_at) FROM bot_retained_groups g JOIN bots b ON b.id=g.bot_id
      WHERE b.owner_id<>? AND g.kind='workspace' AND g.workspace_tree='work' AND g.expires_at>?)`).get(owner,now,owner,now);
  return {pending:Number(pending?.n??0),until:Number(until?.deadline??0)};
}
export function removeManagedBots(sql:DatabaseSync,owner:string){
  sql.prepare('DELETE FROM bots WHERE owner_id<>?').run(owner);
  sql.prepare("DELETE FROM metadata WHERE key='bot_managed_host_storage'").run();
}
