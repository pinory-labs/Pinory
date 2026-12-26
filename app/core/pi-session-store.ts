type PiSessionStore = Pick<typeof import("@earendil-works/pi-coding-agent"), "SessionManager" | "buildSessionContext">;
let store: Promise<PiSessionStore> | undefined;

/** Reuse Pi's session rules without loading its CLI, extensions, and Agent runtime. */
export function loadPiSessionStore(): Promise<PiSessionStore> {
  return store ??= importSessionStore().catch(error => { store = undefined; throw error; });
}

async function importSessionStore(): Promise<PiSessionStore> {
  const root = import.meta.resolve("@earendil-works/pi-coding-agent");
  const entry = new URL("./core/session-manager.js", root).href;
  try {
    const session = await import(entry) as Partial<PiSessionStore>;
    if (typeof session.buildSessionContext === "function" && typeof session.SessionManager === "function") {
      return { buildSessionContext: session.buildSessionContext, SessionManager: session.SessionManager };
    }
  } catch (error) {
    const missing = error as NodeJS.ErrnoException & { url?: string };
    if (missing.code !== "ERR_MODULE_NOT_FOUND" || missing.url !== entry) throw error;
  }
  return await import(root) as PiSessionStore;
}
