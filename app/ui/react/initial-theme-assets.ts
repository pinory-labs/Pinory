import type { WorkspaceTheme } from "../../../resources/extension-runtime/workspace-theme.ts";
import type { LoadWorkspaceResource } from "./useWorkspaceThemeResources.ts";

/** Prime one entry, then transfer its reads to the mounted theme. HTTP owns reuse across entries. */
export class InitialThemeAssets {
  private readonly abort = new AbortController();
  private readonly pending = new Map<string, Promise<Blob>>();

  constructor(frontend: WorkspaceTheme["frontend"], load: LoadWorkspaceResource) {
    const { html, script, style } = frontend;
    for (const path of new Set([html, script, style])) {
      if (!path) continue;
      const asset = load(path, this.abort.signal);
      void asset.catch(() => {}); // The renderer owns error handling once it takes the read.
      this.pending.set(path, asset);
    }
  }

  take(path: string, signal: AbortSignal): Promise<Blob> | undefined {
    const asset = this.pending.get(path);
    if (!asset) return;
    this.pending.delete(path);
    const cancel = () => this.abort.abort(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    return asset.then(blob => { signal.throwIfAborted(); return blob; })
      .finally(() => signal.removeEventListener("abort", cancel));
  }

  dispose(): void { this.pending.clear(); this.abort.abort(); }
}
