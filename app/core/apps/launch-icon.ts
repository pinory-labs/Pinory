import { createHash } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { appIconShapes, type AppIconName } from "../../shared/app-icons.ts";
import type { AppDeclaration } from "../../shared/apps.ts";
import { resolveExtensionPanelAsset } from "../extension-assets.ts";

const maxIconBytes = 2 * 1024 * 1024;
type IconView = Pick<AppDeclaration, "entry" | "iconAsset">;

async function readAppIconAsset(root: string, view: IconView, excluded?: (path: string) => boolean) {
  if (!view.iconAsset) throw new Error("应用图标未声明，请在 app.json 中设置 iconAsset");
  const asset = resolveExtensionPanelAsset(root, view.entry, view.iconAsset);
  const handle = await open(asset.filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat(), current = lstatSync(asset.filePath);
    const inside = relative(await realpath(root), await realpath(asset.filePath));
    if (!stat.isFile() || current.isSymbolicLink() || current.dev !== stat.dev || current.ino !== stat.ino
      || isAbsolute(inside) || inside.startsWith("..") || excluded?.(inside.replaceAll("\\", "/"))) throw new Error("应用图标不在可分发的资源目录中");
    if (stat.size > maxIconBytes) throw new Error("应用图标不能超过 2 MiB");
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(data, { position: 0 });
    if (bytesRead !== stat.size) throw new Error("应用图标已变更，请重试");
    return { data: data.subarray(0, bytesRead), contentType: asset.contentType };
  } finally { await handle.close(); }
}

export async function validateAppIcons(root: string, views: readonly IconView[], excluded?: (path: string) => boolean) {
  let first: Buffer | undefined;
  const seen = new Set<string>();
  for (const view of views) {
    if (!view.iconAsset) throw new Error(`${view.entry} 缺少应用图标，请在 app.json 中设置 iconAsset 后再发布`);
    const key = `${view.entry}:${view.iconAsset}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const png = await renderAppLaunchIcon("app", await readAppIconAsset(root, view, excluded), 128);
      first ??= png;
    } catch (error) {
      const detail = error instanceof Error && /^(应用图标|PNG\/WebP|SVG )/.test(error.message) ? error.message : "请检查图片是否存在且格式正确";
      throw new Error(`iconAsset (${view.iconAsset}): ${detail}`);
    }
  }
  return first;
}

export async function appIconPng(root: string, view: IconView, size: 64 | 128 | 512) {
  if (!view.iconAsset) return renderAppLaunchIcon("app", undefined, size);
  try { return await renderAppLaunchIcon("app", await readAppIconAsset(root, view), size); }
  catch { return renderAppLaunchIcon("app", undefined, size); }
}

const cache = new Map<string, Buffer>();
export async function renderAppLaunchIcon(icon: AppIconName | undefined, asset?: { data: Buffer; contentType: string }, size: 64 | 128 | 512 = 512): Promise<Buffer> {
  if (asset && asset.data.length > maxIconBytes) throw new Error("应用图标不能超过 2 MiB");
  const key = createHash("sha256").update(`${size}:${asset?.contentType ?? "shape"}:`).update(asset?.data ?? icon ?? "app").digest("hex");
  const saved = cache.get(key); if (saved) return saved;
  let png: Buffer;
  if (asset && asset.contentType !== "image/svg+xml") {
    const { createRastermill, readImageProbeFromHeader } = await import("rastermill");
    const source = readImageProbeFromHeader(asset.data);
    if (!source || !["png", "webp"].includes(source.format) || asset.contentType !== `image/${source.format}`) throw new Error("应用图标格式无效");
    if (source.width !== 512 || source.height !== 512)
      throw new Error(`PNG/WebP 应用图标必须为 512×512 像素，当前为 ${source.width}×${source.height}`);
    png = (await createRastermill({ limits: { inputPixels: 512 * 512, outputPixels: size * size } }).encode(asset.data, { format: "png", resize: { width: size, height: size } })).data;
  } else {
    const svg = asset?.data.toString("utf8") ?? `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#eef2ff"/><g transform="translate(4 4)" stroke="#4f63cc" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round">${appIconShapes[icon ?? "app"] ?? appIconShapes.app}</g></svg>`;
    // Icons are self-contained assets. Never let SVG image references read the host filesystem.
    if (/\b(?:href|src)\s*=\s*["'](?!#|data:image\/(?:png|jpeg|webp);base64,)/i.test(svg)
      || [...svg.matchAll(/url\(([^)]*)\)/gi)].some(match => !match[1]!.trim().replace(/^['"]|['"]$/g, "").startsWith("#"))) throw new Error("SVG 图标不能引用外部资源");
    const { Resvg } = await import("@resvg/resvg-js");
    const renderer = new Resvg(svg, { fitTo: { mode: "width", value: size }, font: { loadSystemFonts: false } });
    if (renderer.width !== renderer.height || !(renderer.width > 0))
      throw new Error(`SVG 应用图标必须使用正方形画布，当前为 ${renderer.width}×${renderer.height}`);
    png = renderer.render().asPng();
  }
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  cache.set(key, png); return png;
}
