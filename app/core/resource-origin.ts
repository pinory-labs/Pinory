/** Versions and artifact digests do not change who owns an installation. */
export type ResourceOrigin = {
  marketId: string;
  marketUrl: string;
  packageId: string;
  publisherId: string;
};

export function resourceOriginKey(origin: ResourceOrigin | undefined): string | undefined {
  return origin && JSON.stringify([origin.marketId, origin.marketUrl, origin.packageId, origin.publisherId]);
}

export function readResourceOriginKey(key: string): ResourceOrigin | undefined {
  try {
    const values = JSON.parse(key);
    if (!Array.isArray(values) || values.length !== 4 || !values.every(value => typeof value === "string" && value)) return;
    const [marketId, marketUrl, packageId, publisherId] = values;
    return { marketId, marketUrl, packageId, publisherId };
  } catch { /* An unreadable origin never authorizes a replacement. */ }
}
