import { createHash } from "node:crypto";
import { appIconShapes, type AppIconName } from "../../shared/app-icons.ts";

const cache = new Map<string, Buffer>();
export async function renderAppLaunchIcon(icon: AppIconName | undefined, asset?: { data: Buffer; contentType: string }, size: 128 | 512 = 512): Promise<Buffer> {
  if (asset && asset.data.length > 2 * 1024 * 1024) throw new Error("应用图标过大");
  const key = createHash("sha256").update(`${size}:${asset?.contentType ?? "shape"}:`).update(asset?.data ?? icon ?? "app").digest("hex");
  const saved = cache.get(key); if (saved) return saved;
  let png: Buffer;
  if (asset && asset.contentType !== "image/svg+xml") {
    const { createRastermill } = await import("rastermill");
    png = (await createRastermill({ limits: { inputPixels: 4096 * 4096, outputPixels: size * size } }).encode(asset.data, { format: "png", resize: { width: size, height: size, fit: "cover", enlarge: true } })).data;
  } else {
    const svg = asset?.data.toString("utf8") ?? `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#eef2ff"/><g transform="translate(4 4)" stroke="#4f63cc" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round">${appIconShapes[icon ?? "app"] ?? appIconShapes.app}</g></svg>`;
    // Icons are self-contained assets. Never let SVG image references read the host filesystem.
    if (/\b(?:href|src)\s*=\s*["'](?!#|data:image\/(?:png|jpeg|webp);base64,)/i.test(svg)
      || [...svg.matchAll(/url\(([^)]*)\)/gi)].some(match => !match[1]!.trim().replace(/^['"]|['"]$/g, "").startsWith("#"))) throw new Error("SVG 图标不能引用外部资源");
    const { Resvg } = await import("@resvg/resvg-js");
    let renderer = new Resvg(svg, { fitTo: { mode: "width", value: size }, font: { loadSystemFonts: false } });
    // Resvg's width/height describe the source, not the scaled pixel buffer.
    const ratio = renderer.height / renderer.width;
    if (!Number.isFinite(ratio) || ratio < 1 / 32 || ratio > 32) throw new Error("应用图标比例无效");
    if (ratio > 1) renderer = new Resvg(svg, { fitTo: { mode: "height", value: size }, font: { loadSystemFonts: false } });
    const rendered = renderer.render();
    if (rendered.width === size && rendered.height === size) png = rendered.asPng();
    else {
      const { encodePngRgba } = await import("rastermill");
      const pixels = rendered.pixels, square = Buffer.alloc(size * size * 4);
      const x = Math.floor((size - rendered.width) / 2), y = Math.floor((size - rendered.height) / 2);
      for (let row = 0; row < rendered.height; row++) pixels.copy(square, ((y + row) * size + x) * 4, row * rendered.width * 4, (row + 1) * rendered.width * 4);
      png = encodePngRgba(square, size, size);
    }
  }
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  cache.set(key, png); return png;
}
