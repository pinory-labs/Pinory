import defaults from "./download-sources.json" with { type: "json" };
import { createHash } from "node:crypto";
import { networkInterfaces } from "node:os";

function fields(value, keys, path) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected object: ${path}`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`Unknown field: ${path}.${key}`);
}

export function downloadPolicy(input = {}) {
  fields(input, ["runtime","packages","catalog"], "sources");
  const policy = structuredClone(defaults);
  if (input.catalog !== undefined) {
    const catalog = input.catalog;
    fields(catalog, Object.keys(catalog ?? {}), "catalog");
    if (Object.keys(catalog).length > 64) throw new Error("Too many catalog entries");
    for (const [id, source] of Object.entries(catalog)) {
      const path = `catalog.${id}`;
      if (!/^[a-z][\w-]{0,63}$/.test(id) || Object.hasOwn(Object.prototype,id)) throw new Error(`Invalid source ID: ${path}`);
      fields(source, ["protocol","base"], path);
      if (![...Object.keys(defaults.runtime),...Object.keys(defaults.packages)].includes(source.protocol))
        throw new Error(`Invalid ${path}.protocol`);
      let url;
      try { url = new URL(source.base); } catch { throw new Error(`Invalid ${path}.base`); }
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search ||
          !url.pathname.endsWith("/") || url.href !== source.base || url.href.length > 512)
        throw new Error(`Expected HTTPS directory without credentials: ${path}.base`);
      if (Object.hasOwn(defaults.catalog,id) && (source.base !== defaults.catalog[id].base || source.protocol !== defaults.catalog[id].protocol))
        throw new Error(`Reserved source ID: ${path}`);
      policy.catalog[id] = { protocol: source.protocol, base: url.href };
    }
  }
  for (const section of ["runtime","packages"]) {
    if (input[section] === undefined) continue;
    fields(input[section], Object.keys(defaults[section]), section);
    for (const [group, selection] of Object.entries(input[section])) {
      const path = `${section}.${group}`;
      const fixed = selection?.mode === "fixed";
      fields(selection, fixed ? ["mode","source"] : ["mode","sources"], path);
      const ids = fixed ? [selection.source] : selection.sources;
      if ((!fixed && selection.mode !== "auto") || !Array.isArray(ids) || !ids.length || ids.length > 8 ||
          new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string" || policy.catalog[id]?.protocol !== group))
        throw new Error(`Invalid source list: ${path}.${fixed ? "source" : "sources"}`);
      policy[section][group] = structuredClone(selection);
    }
  }
  return policy;
}

const rankings = new Map();
export function resetSourceRankings() { rankings.clear(); }

async function probe(base, sample, download, group) {
  const started = performance.now();
  const response = await download(new URL(sample,base).href, {
    redirect: "error", signal: AbortSignal.timeout(3500), headers: { Range: "bytes=0-32767",
      ...(group === "pypi" ? { accept: "application/vnd.pypi.simple.v1+json" } : {}) }
  });
  const reader = response.body?.getReader();
  if (!reader) return Infinity;
  try {
    if ([404,410].includes(response.status)) return -1;
    if (![200,206].includes(response.status) || /text\/html/i.test(response.headers.get("content-type") ?? "")) return Infinity;
    let first, bytes = 0;
    while (bytes < 32768) {
      const part = await reader.read();
      if (part.done) break;
      first ??= performance.now() - started;
      bytes += Math.min(part.value.length, 32768 - bytes);
    }
    return bytes ? first + (performance.now() - started - first) * 32768 / bytes : Infinity;
  } finally { await reader.cancel().catch(()=>{}); }
}

export async function artifactSources(policy, section, group, sample, download) {
  if (policy === null) throw new Error("Host download policy not synced. Retry after connecting to the account system.");
  const config = policy ?? defaults;
  const selection = config[section][group];
  const ids = selection.mode === "fixed" ? [selection.source] : selection.sources;
  const items = ids.map(id => ({id, ...config.catalog[id]}));
  if (items.length === 1) return items;
  let network;
  try { network = Object.values(networkInterfaces()).flat().filter(i => i && !i.internal).map(i => i.address).sort(); }
  catch { network = []; }
  const key = createHash("sha256").update(JSON.stringify([section,group,items,network,process.env.HTTPS_PROXY,
    process.env.HTTP_PROXY,process.env.NO_PROXY,process.env.https_proxy,process.env.http_proxy,process.env.no_proxy])).digest("hex");
  const hit = rankings.get(key);
  if (hit && hit.until > Date.now()) {
    const value = await hit.value;
    const candidates = hit.sample === sample ? value.candidates : value.batch;
    if (!candidates.length) throw new Error(`No configured ${group} source has the requested artifact`);
    return candidates;
  }
  if (!sample) return items;
  const value = (async () => {
    const scores = [];
    for (let i=0;i<items.length;i+=3) {
      const results = await Promise.allSettled(items.slice(i,i+3).map(item=>probe(item.base,sample,download,group)));
      scores.push(...results.map(r=>r.status==="fulfilled" ? r.value : Infinity));
    }
    const ranked = items.map((item,i)=>({item,score:scores[i]})).filter(x=>x.score>=0).sort((a,b)=>a.score-b.score);
    // Some registries reject range requests. Keep them only as full-request fallbacks.
    if (!ranked.some(x => Number.isFinite(x.score))) rankings.delete(key);
    const candidates = ranked.map(x=>x.item);
    return { candidates, batch: [...candidates, ...items.filter((_,i)=>scores[i]<0)] };
  })();
  if (rankings.size >= 32) rankings.delete(rankings.keys().next().value);
  rankings.set(key,{value,sample,until:Date.now()+120000});
  try {
    const { candidates } = await value;
    if (!candidates.length) throw new Error(`No configured ${group} source has the requested artifact`);
    return candidates;
  } catch (error) { rankings.delete(key); throw error; }
}
