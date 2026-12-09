import { mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import { canonicalLocale, parseLocaleCatalog, prepareLocaleSupplement } from "../../../../resources/extension-runtime/localization.mjs";
import chinese from "./pinory-locales/zh-CN.json";
import english from "./pinory-locales/en.json";

const defaults = parseLocaleCatalog(JSON.stringify(chinese));
const validation = { sourceVersion: defaults.sourceVersion, defaults: defaults.messages };
const packaged = { en: parseLocaleCatalog(JSON.stringify(english), validation) };
const limit = 256 * 1024;

async function readCatalog(dir, language) {
  let file;
  try {
    const path = join(dir, language + ".json");
    if (relative(path, await realpath(path))) return;
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) return;
    const bytes = Buffer.alloc(stat.size + 1);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await file.read(bytes, read, bytes.length - read, read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    if (read !== stat.size) return;
    return parseLocaleCatalog(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, read)), { language, ...validation });
  } catch {
    // No accessible or usable catalog. Callers can still use package messages.
  } finally { await file?.close(); }
}

export async function handleHttp({ context, signal }) {
  const { request, response, pinory } = context;
  const reply = (status, value) => response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(value));
  if (!["GET", "POST"].includes(request.method)) { response.writeHead(405, { allow: "GET, POST" }).end(); return; }
  const language = canonicalLocale(new URL(request.url, "http://local").searchParams.get("language"));
  if (!language || !pinory.data.project) { reply(404, { code: "LOCALE_UNAVAILABLE" }); return; }

  let dir;
  try {
    dir = join(await realpath(pinory.data.project), "locales");
    if (request.method === "POST") await mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    const actual = await realpath(dir).catch(error => {
      if (request.method === "GET" && error.code === "ENOENT") return undefined;
      throw error;
    });
    if (actual && relative(dir, actual)) throw new Error("Invalid locale storage");
  } catch { reply(404, { code: "LOCALE_UNAVAILABLE" }); return; }
  if (request.method === "GET") {
    const catalog = await readCatalog(dir, language);
    reply(200, { catalog: catalog ?? null, canGenerate: language === "fr" });
    return;
  }

  // This example offers French supplement generation. No request-provided
  // path, source text, model or extra context enters the inference.
  if (language !== "fr") { reply(400, { code: "LOCALE_UNSUPPORTED" }); return; }
  const lease = await pinory.locks.acquire("locale:" + language, { signal, wait: false }).catch(() => undefined);
  if (!lease) { reply(409, { code: "LOCALE_BUSY" }); return; }
  try {
    const catalog = await readCatalog(dir, language);
    const work = prepareLocaleSupplement({ language, defaults, packaged: packaged[language], supplement: catalog });
    if (!work) { reply(200, catalog); return; }
    const { text } = await pinory.ai.generate({ prompt: work.prompt, systemPrompt: work.systemPrompt, maxTokens: 1600, signal });
    const translated = work.accept(text);
    signal.throwIfAborted();
    if (relative(dir, await realpath(dir))) throw new Error("Invalid locale storage");
    if (JSON.stringify(await readCatalog(dir, language)) !== JSON.stringify(catalog)) { reply(409, { code: "LOCALE_CHANGED" }); return; }
    const temporary = join(dir, ".locale-" + randomUUID());
    const target = join(dir, language + ".json");
    const file = await open(temporary, "wx", 0o600);
    try {
      try { await file.writeFile(JSON.stringify(translated, null, 2) + "\n", "utf8"); }
      finally { await file.close(); }
      signal.throwIfAborted();
      await rename(temporary, target);
    } finally { await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; }); }
    reply(200, translated);
  } catch { reply(422, { code: "LOCALE_GENERATION_FAILED" }); }
  finally { await pinory.locks.release(lease); }
}
