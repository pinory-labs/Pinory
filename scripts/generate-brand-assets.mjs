// The approved mark and outlined wordmark are the editable masters.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const brand = resolve(root, "public/brand");
const icons = resolve(root, "public/icons");
mkdirSync(icons, { recursive: true });
const purple = "#6856d9";
const readMaster = name => readFileSync(resolve(brand, `pinory-${name}.svg`), "utf8");
const contents = svg => svg.replace(/^<svg\b[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const mark = contents(readMaster("mark"));
const wordmark = contents(readMaster("wordmark"));
const svg = (viewBox, body, color) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" style="color:${color}" fill="currentColor">${body}</svg>\n`;
const png = (source, width) => new Resvg(source, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: false } }).render().asPng();
const designs = [
  ["mark", "0 0 128 128", mark, 1024],
  ["wordmark", "0 0 370 114", wordmark, 1110],
  ["logo", "0 0 590 150", `<g transform="translate(12 10)">${mark}</g><g transform="translate(180 17)">${wordmark}</g>`, 1770],
];

for (const [name, box, body, width] of designs) {
  for (const [suffix, color] of [["", purple], ["-mono", "#111111"], ["-inverse", "#ffffff"]]) {
    const source = svg(box, body, color);
    // Keep the approved, editable masters byte-for-byte intact.
    if (suffix || name === "logo") writeFileSync(resolve(brand, `pinory-${name}${suffix}.svg`), source);
    if (suffix !== "-mono") writeFileSync(resolve(brand, `pinory-${name}${suffix}.png`), png(source, width));
  }
}

// Keep the mark inside the central 80% circle for all maskable icon shapes.
const appIcon = rounded => svg("0 0 512 512", `<rect width="512" height="512"${rounded ? ' rx="112"' : ""} fill="${purple}"/><g transform="translate(64 64) scale(3)">${mark}</g>`, "#ffffff");
writeFileSync(resolve(icons, "pinory.svg"), appIcon(true));
for (const [name, size] of [["pinory-192.png", 192], ["pinory-512.png", 512], ["apple-touch-icon.png", 180]]) {
  writeFileSync(resolve(icons, name), png(appIcon(false), size));
}
console.log("Exported final Pinory SVG/PNG artwork and application icons.");
