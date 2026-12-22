import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflate, crc32 } from "node:zlib";
import yauzl from "yauzl";
import { distributionManifest, safeArchivePath, validateThemeDistributionEntry } from "./package-contract.ts";
import {
  parseWorkspaceTheme, workspaceThemeAssetLimit, workspaceThemeAssetPaths, workspaceThemeAssetsLimit,
  workspaceThemeFileLimit, workspaceThemePreviewLimit, workspaceThemeZipLimit, themeSourceText, type WorkspaceTheme,
} from "./workspace-theme.ts";
import { WorkspaceThemeValidationError } from "./workspace-theme-validation.ts";
import { ThemeLocaleFiles, themeLocaleCount, themeLocaleLimit } from "./workspace-theme-text.ts";

export type WorkspaceThemePackage = Readonly<{ theme: WorkspaceTheme; assets: ReadonlyMap<string, Uint8Array> }>;
const manifestLimit = 64 * 1024;
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

async function verifyThemeImage(path: string, bytes: Buffer, preview: boolean, signal?: AbortSignal): Promise<void> {
  const label = preview ? "预览图" : "壁纸";
  const fail = () => { throw new WorkspaceThemeValidationError(`${label}必须是有效的静态 PNG：${path}`); };
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngSignature)) fail();
  let offset = 8, expected = 0, chunks = 0, ended = false;
  const imageData: Buffer[] = [];
  while (offset + 12 <= bytes.length) {
    if (++chunks > 8192) fail();
    const length = bytes.readUInt32BE(offset), end = offset + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) fail();
    const kind = bytes.toString("latin1", offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(kind) || ["acTL", "fcTL", "fdAT", "iCCP", "zTXt", "iTXt"].includes(kind)) fail();
    if (offset === 8) {
      if (kind !== "IHDR" || length !== 13) fail();
      const width = bytes.readUInt32BE(offset + 8), height = bytes.readUInt32BE(offset + 12);
      const edgeLimit = preview ? 1280 : 4096;
      if (!width || !height || width > edgeLimit || height > edgeLimit || width * height > 8_388_608) {
        throw new WorkspaceThemeValidationError(`${label}尺寸超限：${path}`);
      }
      const depth = bytes[offset + 16], color = bytes[offset + 17];
      const format: Record<number, number[]> = { 0: [1, 1, 2, 4, 8, 16], 2: [3, 8, 16], 3: [1, 1, 2, 4, 8], 4: [2, 8, 16], 6: [4, 8, 16] };
      if (!format[color]?.slice(1).includes(depth) || bytes[offset + 18] !== 0 ||
        bytes[offset + 19] !== 0 || bytes[offset + 20] > 1) fail();
      const passes = bytes[offset + 20] === 0 ? [[0, 0, 1, 1]] :
        [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
      for (const [x, y, dx, dy] of passes) {
        if (width <= x || height <= y) continue;
        const columns = Math.ceil((width - x) / dx), rows = Math.ceil((height - y) / dy);
        expected += rows * (1 + Math.ceil(columns * depth * format[color][0] / 8));
      }
    } else if (kind === "IHDR") fail();
    if (kind === "IDAT") imageData.push(bytes.subarray(offset + 8, end));
    if (kind === "IEND") {
      if (!imageData.length || length || end + 4 !== bytes.length) fail();
      ended = true;
      break;
    }
    offset = end + 4;
  }
  if (!ended) fail();
  let inflated = 0;
  await pipeline(Readable.from(imageData), createInflate(), async stream => {
    for await (const chunk of stream) {
      inflated += chunk.length;
      if (inflated > expected) fail();
    }
  }, { signal }).catch(error => {
    if (isInvalidCompressedData(error)) fail();
    throw error;
  });
  if (inflated !== expected) fail();
}

type Market = { id: string; kind: string; version: string };
type PackageWithManifest = WorkspaceThemePackage & { manifest?: ReturnType<typeof distributionManifest.parse>; fileCount: number; expandedBytes: number };

function isInvalidCompressedData(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR";
}

function readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry, limit: number, zipError: (error: Error) => Error, signal?: AbortSignal): Promise<Buffer> {
  if (entry.uncompressedSize > limit) throw new WorkspaceThemeValidationError(`主题包文件过大：${entry.fileName}`);
  return (async () => {
    signal?.throwIfAborted();
    const stream = await new Promise<Readable>((resolve, reject) =>
      zip.openReadStream(entry, (e, s) => e ? reject(zipError(e)) : resolve(s!)));
    let bytes = 0, checksum = 0;
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        bytes += chunk.length;
        if (bytes > limit || bytes > entry.uncompressedSize) throw new WorkspaceThemeValidationError("主题包展开体积超限");
        checksum = crc32(chunk, checksum);
        chunks.push(chunk);
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof WorkspaceThemeValidationError || !(error instanceof Error)) throw error;
      throw zipError(error);
    }
    if (bytes !== entry.uncompressedSize || checksum !== entry.crc32) throw new WorkspaceThemeValidationError("主题包文件校验失败");
    return Buffer.concat(chunks, bytes);
  })();
}

export async function readWorkspaceThemeArchive(source: string | Buffer, market?: Market, signal?: AbortSignal): Promise<PackageWithManifest> {
  const size = typeof source === "string" ? (await stat(source)).size : source.length;
  if (!size || size > workspaceThemeZipLimit) throw new WorkspaceThemeValidationError("主题 ZIP 体积超限");
  // yauzl reports format errors through callbacks and streams. For HTTP
  // uploads it reads only a Buffer; never expose its raw diagnostics.
  const zipError = (error: Error) => typeof source !== "string"
    ? new WorkspaceThemeValidationError("主题 ZIP 无效或已损坏", { cause: error }) : error;
  signal?.throwIfAborted();
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    const options = { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true };
    const callback = (err: Error | null, zip: yauzl.ZipFile) => err ? reject(zipError(err)) : resolve(zip);
    if (typeof source === "string") yauzl.open(source, options, callback);
    else yauzl.fromBuffer(source, options, callback);
  });
  try {
    // Index names and sizes first. Only the two manifests and declared resources may be inflated.
    const entries = await new Promise<Map<string, yauzl.Entry>>((resolve, reject) => {
      const result = new Map<string, yauzl.Entry>(), names = new Set<string>();
      zip.on("error", error => reject(zipError(error)));
      zip.on("end", () => resolve(result));
      zip.on("entry", (entry: yauzl.Entry) => {
        try {
          signal?.throwIfAborted();
          const name = entry.fileName, key = name.replace(/\/$/, "").normalize("NFC").toLowerCase();
          const directory = name.endsWith("/");
          const type = (entry.externalFileAttributes >>> 16) & 0xf000;
          if (!safeArchivePath(name) || names.has(key) || type && type !== (directory ? 0x4000 : 0x8000) ||
            entry.generalPurposeBitFlag & 1 || directory && entry.uncompressedSize) throw new WorkspaceThemeValidationError("主题 ZIP 包含不安全或重复的文件");
          if (result.size >= 96 + themeLocaleCount) throw new WorkspaceThemeValidationError("主题 ZIP 文件数量超限");
          result.set(name, entry);
          names.add(key);
          zip.readEntry();
        } catch (error) { reject(error); }
      });
      zip.readEntry();
    });
    const definitionEntry = entries.get("theme.json");
    if (!definitionEntry) throw new WorkspaceThemeValidationError("主题 ZIP 根目录缺少 theme.json");
    const definitionBytes = await readEntry(zip, definitionEntry, workspaceThemeFileLimit, zipError, signal);
    let definition: string;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try { definition = decoder.decode(definitionBytes); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      throw new WorkspaceThemeValidationError("theme.json 必须使用 UTF-8");
    }
    const locales = new ThemeLocaleFiles();
    const localePaths = [...entries.keys()].filter(path => path.startsWith("locales/") && path !== "locales/");
    let localeBytes = 0;
    for (const path of localePaths) {
      const bytes = await readEntry(zip, entries.get(path)!, themeLocaleLimit, zipError, signal);
      locales.add(path, bytes);
      localeBytes += bytes.length;
    }
    let manifest;
    let theme: WorkspaceTheme;
    if (market) {
      const record = entries.get("pinory-package.json");
      if (!record) throw new WorkspaceThemeValidationError("商城主题包缺少发布清单");
      let value: unknown;
      try { value = JSON.parse((await readEntry(zip, record, manifestLimit, zipError, signal)).toString("utf8")); }
      catch (error) {
        if (error instanceof SyntaxError) throw new WorkspaceThemeValidationError("主题发布清单不是有效的 JSON");
        throw error;
      }
      const parsed = distributionManifest.safeParse(value);
      if (!parsed.success) throw new WorkspaceThemeValidationError("主题发布清单无效");
      manifest = parsed.data;
      if (manifest.id !== market.id || manifest.kind !== market.kind || manifest.version !== market.version) {
        throw new WorkspaceThemeValidationError("主题发布清单与登记的商品或版本不一致");
      }
      theme = validateThemeDistributionEntry(manifest, definition, locales);
    } else theme = parseWorkspaceTheme(definition, locales);
    const paths = workspaceThemeAssetPaths(theme);
    const expected = new Set(["theme.json", ...(market ? ["pinory-package.json"] : []), ...localePaths, ...paths]);
    const directories = new Set([...expected].flatMap(path => {
      const parts = path.split("/");
      return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/") + "/");
    }));
    for (const name of entries.keys()) {
      if (!expected.has(name) && !directories.has(name)) throw new WorkspaceThemeValidationError(`主题包包含未声明的文件：${name}`);
    }
    const assets = new Map<string, Uint8Array>();
    const previews = new Set(Object.values(theme.previews ?? {}));
    let total = 0;
    for (const path of paths) {
      const entry = entries.get(path);
      if (!entry) throw new WorkspaceThemeValidationError(`主题包缺少资源：${path}`);
      if ((total += entry.uncompressedSize) > workspaceThemeAssetsLimit) throw new WorkspaceThemeValidationError("主题包资源总大小超过 8 MiB");
      const web = theme.frontend;
      const webSource = web && [web.html, web.style, web.script].includes(path);
      const isPreview = previews.has(path);
      const bytes = await readEntry(zip, entry, isPreview ? workspaceThemePreviewLimit : workspaceThemeAssetLimit, zipError, signal);
      if (webSource) themeSourceText(path,bytes);
      else await verifyThemeImage(path, bytes, isPreview, signal);
      assets.set(path, bytes);
    }
    return { theme, assets, manifest, fileCount: expected.size,
      expandedBytes: total + localeBytes + definitionEntry.uncompressedSize + (entries.get("pinory-package.json")?.uncompressedSize ?? 0) };
  } finally { zip.close(); }
}
