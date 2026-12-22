import { observable, runInAction } from "mobx";
import { interfaceLanguageSignalKey, interfacePreferenceEndpoint, type InterfaceLanguagePreferenceScope,
  type ExtensionLanguageKey, type InterfacePreferenceState } from "../../shared/interface-locales.ts";

export type LanguageScope = { projectId: string; sessionId: string };

/** A workspace owns one preference snapshot. Only an invalidation signal crosses tabs. */
export class LanguagePreferences {
  readonly extensions = observable.map<string, string>();
  private extensionRevision = 0;
  private readonly scope?: LanguageScope;

  constructor(scope?: LanguageScope) { this.scope = scope; }

  private async request<T>(method: "GET" | "PUT" | "PATCH" | "DELETE", body?: object): Promise<T> {
    const query = this.scope ? `?projectId=${encodeURIComponent(this.scope.projectId)}` : "";
    const response = await fetch(`${interfacePreferenceEndpoint}${query}`, {
      method, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: {
        ...(this.scope && { "X-Pinory-Session": this.scope.sessionId }),
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Interface preference service: HTTP ${response.status}`);
    const result = await response.json();
    if (method !== "GET") {
      try { localStorage.setItem(interfaceLanguageSignalKey, `${Date.now()}:${Math.random()}`); } catch { /* optional storage */ }
    }
    return result;
  }

  async read() {
    const revision = ++this.extensionRevision;
    const state = await this.request<InterfacePreferenceState>("GET");
    if (revision === this.extensionRevision) runInAction(() => this.extensions.replace(state.extensions ?? {}));
    return state;
  }

  save(preference: string, scope: InterfaceLanguagePreferenceScope) {
    if (scope === "project" && !this.scope) throw new Error("No active project");
    return this.request<InterfacePreferenceState>("PUT", { preference, scope });
  }

  followAccount() {
    if (!this.scope) throw new Error("No active project");
    return this.request<InterfacePreferenceState>("DELETE");
  }

  async saveExtension(extension: ExtensionLanguageKey, language?: string) {
    if (!this.scope) throw new Error("No active project");
    await this.request("PATCH", { extension, language: language ?? null });
    ++this.extensionRevision;
    runInAction(() => {
      if (language) this.extensions.set(extension, language);
      else this.extensions.delete(extension);
    });
  }
}
