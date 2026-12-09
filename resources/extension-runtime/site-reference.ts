export class SiteReferenceError extends Error {}

/** Layout metadata only; authority is established by the host for every file. */
export function siteEntryPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096 || /[\\:#?\x00-\x1f]/.test(value) ||
      value.split("/").some(part => !part || part.startsWith(".") || part.toLowerCase() === "node_modules") || !/\.html?$/i.test(value))
    throw new SiteReferenceError("Expected an HTML entry relative to the site directory");
  return value;
}

export function parseSiteLink(href: string) {
  if (!/^pinory-site:/i.test(href)) return undefined;
  const value = href.slice("pinory-site:".length), query = value.indexOf("?"), hash = value.indexOf("#");
  if (query < 1 || hash >= 0 && hash < query) throw new SiteReferenceError("Invalid site link");
  const root = value.slice(0, query), params = new URLSearchParams(value.slice(query + 1, hash < 0 ? undefined : hash));
  if ([...params.keys()].join() !== "entry" || /[\x00-\x1f?#]/.test(decodeURIComponent(root))) throw new SiteReferenceError("Invalid site link");
  const siteEntry = siteEntryPath(params.get("entry"));
  const entryUrl = siteEntry.split("/").map(encodeURIComponent).join("/");
  return { href: root.replace(/\/$/, "") + "/" + entryUrl + (hash < 0 ? "" : value.slice(hash)), siteEntry };
}
