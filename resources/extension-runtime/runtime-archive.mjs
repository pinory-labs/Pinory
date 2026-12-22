import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { artifactSources, resetSourceRankings } from "./download-sources.mjs";
import defaults from "./download-sources.json" with { type: "json" };

// Only verified runtime archives can use mirrors. Resolver metadata and
// checksums continue to come from the original distribution authority.
export async function fetchRuntimeArchive(asset, archive, language, download, policy, onProgress) {
  const group = language.startsWith("dotnet") ? "dotnet" : language;
  const origin = defaults.catalog[`${group}-origin`];
  if (policy === null) throw new Error("Host download policy not synced");
  const path = origin && asset.url.startsWith(origin.base) ? asset.url.slice(origin.base.length) : undefined;
  if (origin && !path && policy?.runtime?.[group]?.mode === "fixed")
    throw new Error(`Cannot map ${group} archive to the configured source. Check the runtime download policy.`);
  const sources = path ? await artifactSources(policy, "runtime", group, path, download) : [{ base: asset.url }];
  let failure;
  for (const source of sources) {
    const url = path ? new URL(path, source.base).href : asset.url;
    try {
      const response = await download(url, url === asset.url ? {} : {redirect:"error"});
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`Runtime download failed: ${response.status}`);
      }
      const hash = createHash(asset.sha512 ? "sha512" : "sha256");
      const length = Number(response.headers.get("content-length"));
      const total = !response.headers.has("content-encoding") && Number.isSafeInteger(length) && length > 0 ? length : undefined;
      let received = 0;
      await pipeline(response.body, async function* (chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          received += chunk.length;
          onProgress?.({ received, total });
          yield chunk;
        }
      }, createWriteStream(archive, {flags:"wx", mode:asset.rustup ? 0o755 : 0o644}));
      if (hash.digest("hex") !== (asset.sha512 ?? asset.sha256)) throw new Error("Runtime archive checksum mismatch");
      onProgress?.({ received, total: received, verified: true });
      return source;
    } catch (cause) {
      if (cause.code === "EEXIST") throw cause;
      await rm(archive, {force:true});
      if (cause.name === "AbortError" || ["EACCES","ENOSPC","EPERM"].includes(cause.code)) throw cause;
      failure = cause;
    }
  }
  resetSourceRankings();
  throw failure;
}
