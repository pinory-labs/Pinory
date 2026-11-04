const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function sharedFileReferenceRoot(id) {
  if (typeof id !== "string" || !idPattern.test(id)) throw new Error("Invalid shared file identity");
  return `pinory-share://${id.toLowerCase()}/`;
}

export function createSharedFileReference(id, relativePath = "") {
  const root = sharedFileReferenceRoot(id);
  if (typeof relativePath !== "string" || relativePath.includes("\\") || relativePath.includes("\0"))
    throw new Error("Invalid shared file path");
  const segments = relativePath.split("/").filter(Boolean);
  if (segments.some(segment => segment === "." || segment === ".." || /[\x00-\x1f\x7f]/.test(segment)))
    throw new Error("Invalid shared file path");
  return root + segments.map(encodeURIComponent).join("/");
}

export function parseSharedFileReference(value) {
  if (typeof value !== "string" || !value.toLowerCase().startsWith("pinory-share://")) return undefined;
  const match = /^pinory-share:\/\/([^/?#]+)(\/[^?#]*)?$/i.exec(value);
  if (!match || !idPattern.test(match[1])) throw new Error("Invalid shared file reference");
  const segments = (match[2] ?? "").split("/").filter(Boolean).map(segment => {
    let decoded;
    try { decoded = decodeURIComponent(segment); } catch { throw new Error("Invalid shared file reference"); }
    if (!decoded || decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\") || /[\x00-\x1f\x7f]/.test(decoded))
      throw new Error("Invalid shared file reference");
    return decoded;
  });
  return { id: match[1].toLowerCase(), relativePath: segments.join("/") };
}

export function createExtensionDataReference(kind, id, scope, relativePath = "") {
  if (!new Set(["app", "plugin", "skill"]).has(kind) || typeof id !== "string" || !id || typeof scope !== "string"
    || !new Set(["project", "global", "system", "globalDefaults", "systemDefaults"]).has(scope))
    throw new Error("Invalid extension data identity");
  const segments = relativePath ? relativePath.replaceAll("\\", "/").split("/") : [];
  if (segments.some(segment => !segment || segment === "." || segment === ".." || /[\x00-\x1f\x7f]/.test(segment)))
    throw new Error("Invalid extension data path");
  return `pinory-data://${kind}/${encodeURIComponent(id)}/${scope}/${segments.map(encodeURIComponent).join("/")}`;
}

export function parseExtensionDataReference(value) {
  if (typeof value !== "string" || !value.toLowerCase().startsWith("pinory-data://")) return undefined;
  const match = /^pinory-data:\/\/(app|plugin|skill)\/([^/?#]+)\/([^/?#]+)(\/[^?#]*)?$/i.exec(value);
  if (!match) throw new Error("Invalid extension data reference");
  const parts = [match[2], match[3], ...(match[4] ?? "").split("/").filter(Boolean)].map(segment => {
    try { return decodeURIComponent(segment); } catch { throw new Error("Invalid extension data reference"); }
  });
  const [id, scope, ...relativeParts] = parts;
  if (!id || id.includes("/") || id.includes("\\") || /[\x00-\x1f\x7f]/.test(id)
    || !new Set(["project", "global", "system", "globalDefaults", "systemDefaults"]).has(scope)
    || relativeParts.some(segment => !segment || segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\") || /[\x00-\x1f\x7f]/.test(segment)))
    throw new Error("Invalid extension data reference");
  return { kind: match[1].toLowerCase(), id, scope, relativePath: relativeParts.join("/") };
}
