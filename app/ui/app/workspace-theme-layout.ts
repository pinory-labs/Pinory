import { isThemeData, workspaceThemeDataBytes, type ThemeData, type ThemeDataSnapshot, type ThemeDataValue } from "../../shared/workspace-theme-data.ts";
import { WorkspacePresentationError, type WorkspaceThemeDataTransport } from "./workspace-presentation.ts";
import { retryRead } from "./read-retry.ts";

export type ThemeViewState = {
  data: ThemeData;
  ready: boolean;
  error?: "themeLayoutWriteFailed" | "themeLayoutReadFailed";
  set: (key: string, value: unknown) => void;
};
type Changes = Map<string, ThemeDataValue | undefined>;
const writeInterval = 100;
const encoder = new TextEncoder();
function apply(data: ThemeData, changes: Changes) {
  if (!changes.size) return data;
  const result = { ...data };
  for (const [key, value] of changes) {
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result;
}

/** One active write and one latest value per declared key, bound to the original project. */
export class WorkspaceThemeLayout {
  private readonly project: string;
  private readonly transport: WorkspaceThemeDataTransport;
  private readonly listeners = new Set<() => void>();
  private saved: ThemeDataSnapshot = { revision: null, data: {} };
  private pending: Changes = new Map();
  private writing = false;
  private nextWrite = 0;
  private connection?: AbortController;
  private current: ThemeViewState = { ready: false, data: {}, set: (key, value) => this.set(key, value) };

  constructor(project: string, transport: WorkspaceThemeDataTransport) {
    this.project = project;
    this.transport = transport;
  }
  snapshot = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(data: ThemeData, error?: ThemeViewState["error"]) {
    this.current = { ...this.current, data, ready: error !== "themeLayoutReadFailed", error };
    for (const listener of this.listeners) listener();
  }
  connect() {
    const connection = this.connection = new AbortController();
    void retryRead(() => this.transport(this.project, connection.signal), connection.signal).then(value => {
      if (this.connection !== connection) return;
      this.saved = value;
      this.publish(value.data);
    }, () => {
      if (this.connection === connection) this.publish({}, "themeLayoutReadFailed");
    });
    return () => {
      if (this.connection !== connection) return;
      this.connection = undefined;
      // A project switch may finish its bounded write, but must not publish into the next page.
      if (!this.writing) connection.abort();
    };
  }
  discard() {
    this.connection?.abort();
    this.connection = undefined;
    this.pending.clear();
  }
  private set(key: string, value: unknown) {
    if (!this.connection || !this.current.ready || Object.is(this.current.data[key], value)) return;
    const data = { ...this.current.data, [key]: value };
    if (value === undefined) delete data[key];
    if (!isThemeData(data) || encoder.encode(JSON.stringify(data)).length > workspaceThemeDataBytes)
      return this.publish(this.current.data, "themeLayoutWriteFailed");
    // Structured cloning gives an unchanged array/object a new identity on every message.
    if (value && typeof value === "object" && JSON.stringify(value) === JSON.stringify(this.current.data[key])) return;
    this.pending.set(key, data[key]);
    this.publish(data);
    if (!this.writing) void this.flush(this.connection);
  }
  private async flush(connection: AbortController) {
    const { signal } = connection;
    this.writing = true;
    while (!signal.aborted && this.pending.size) {
      const wait = this.nextWrite - performance.now();
      if (wait > 0 && this.connection === connection) {
        await new Promise(resolve => setTimeout(resolve, wait));
        if (signal.aborted) break;
      }
      const batch = this.pending;
      this.pending = new Map();
      let failed = false;
      try {
        for (let attempt = 0; ; attempt++) {
          if (signal.aborted) break;
          try {
            this.nextWrite = performance.now() + writeInterval;
            this.saved = await this.transport(this.project, signal,
              { revision: this.saved.revision, data: apply(this.saved.data, batch) });
            break;
          } catch (error) {
            if (signal.aborted || !(error instanceof WorkspacePresentationError) || attempt >= 3) throw error;
            if (error.status === 409) {
              const latest = await this.transport(this.project, signal);
              // A clear or removal wins over a stale write from another tab.
              if (this.saved.revision && (latest.revision === null || latest.inherited && !this.saved.inherited)) {
                this.saved = latest;
                this.pending.clear();
                throw error;
              }
              this.saved = latest;
            } else if (error.status === 429) await new Promise(resolve => setTimeout(resolve, 185));
            else throw error;
          }
        }
      } catch { failed = true; }
      if (this.connection === connection)
        this.publish(apply(this.saved.data, this.pending), failed ? "themeLayoutWriteFailed" : undefined);
    }
    this.writing = false;
  }
}
