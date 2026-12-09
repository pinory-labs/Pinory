type Lease = { leaseId: string; expiresAt: string };
type Endpoint = { id: string; holders: Map<string, number> };

// Several projects can share one issuer-side terminal. Track who is using it
// without caching the issuer's permission decision or returning an old token.
export class OnlineProductLeases {
  private endpoints = new Map<string, Endpoint>();
  private pending = new Map<string, Promise<unknown>>();

  private async atEndpoint<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key);
    if (!previous && this.pending.size >= 2000) throw new Error('软件授权操作过多，请稍后重试');
    const next = (previous ?? Promise.resolve()).catch(() => {}).then(run);
    this.pending.set(key, next);
    try { return await next; }
    finally { if (this.pending.get(key) === next) this.pending.delete(key); }
  }

  acquire<T extends Lease>(key: string, holder: string, acquire: () => Promise<T>) {
    return this.atEndpoint(key, async () => {
      const now = Date.now();
      for (const [k, endpoint] of this.endpoints) {
        for (const [h, expiry] of endpoint.holders) if (expiry <= now) endpoint.holders.delete(h);
        if (!endpoint.holders.size) this.endpoints.delete(k);
      }
      if (!this.endpoints.has(key) && this.endpoints.size >= 2000) throw new Error('软件授权操作过多，请稍后重试');
      const lease = await acquire();
      let endpoint = this.endpoints.get(key);
      if (endpoint?.id !== lease.leaseId) {
        endpoint = { id: lease.leaseId, holders: new Map() };
        this.endpoints.set(key, endpoint);
      }
      endpoint.holders.set(holder, Date.parse(lease.expiresAt));
      return lease;
    });
  }

  release(key: string, holder: string, release: (id: string) => Promise<unknown>) {
    return this.atEndpoint(key, async () => {
      const endpoint = this.endpoints.get(key);
      if (!endpoint?.holders.has(holder)) return;
      for (const [h, until] of endpoint.holders) {
        if (h !== holder && until > Date.now()) {
          endpoint.holders.delete(holder);
          return;
        }
      }
      if (endpoint.holders.get(holder)! > Date.now()) await release(endpoint.id);
      this.endpoints.delete(key);
    });
  }
}
