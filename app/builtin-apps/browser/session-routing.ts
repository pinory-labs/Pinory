import { createHash } from "node:crypto";

/** One conversation may use simple browser names without colliding with another. */
export function browserSessionNamespace(caller: { panelOwner?: string; sessionId?: string; extensionId?: string; extensionKind?: string }) {
  const owner = caller.panelOwner ? `panel:${caller.panelOwner}` : caller.sessionId ? `session:${caller.sessionId}` : `extension:${caller.extensionKind ?? "app"}:${caller.extensionId ?? "pinory-browser"}`;
  const prefix = `b${digest(owner)}_`;
  return {
    owner: prefix,
    owns: (session: unknown) => typeof session === "string" && session.startsWith(prefix),
    arguments<T extends Record<string, unknown>>(args: T): T & { sessionOwner: string; sessionName?: string } {
      if (args.session === undefined) return { ...args, sessionOwner: prefix };
      if (typeof args.session !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(args.session)) throw new Error("invalid browser session name");
      return { ...args, session: `${prefix}${digest(args.session)}`, sessionName: args.session, sessionOwner: prefix };
    }
  };
}

function digest(value: string) { return createHash("sha256").update(value).digest("hex").slice(0, 20); }

export function publicBrowserResult<T>(value: T, names: Map<string, string> = new Map()): T {
  function collect(item: unknown) {
    if (!item || typeof item !== "object") return;
    const record = item as Record<string, unknown>;
    if (typeof record.session === "string" && typeof record.sessionName === "string") names.set(record.session, record.sessionName);
    for (const child of Object.values(record)) collect(child);
  }
  function visit(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(visit);
    if (!item || typeof item !== "object") return item;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(item)) {
      if (key === "sessionOwner" || key === "sessionName") continue;
      if (key === "session" && typeof child === "string") result[key] = names.get(child) ?? child;
      else if (key === "text" && typeof child === "string") {
        try { const json = JSON.parse(child); collect(json); result[key] = JSON.stringify(visit(json), null, 2); }
        catch { result[key] = child; }
      } else result[key] = visit(child);
    }
    return result;
  }
  collect(value);
  return visit(value) as T;
}
