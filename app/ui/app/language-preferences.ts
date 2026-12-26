import { observable, runInAction } from "mobx";
import { interfaceLanguageSignalKey, interfacePreferenceEndpoint, type InterfaceLanguagePreferenceScope,
  type ExtensionLanguageKey, type InterfacePreferenceState } from "../../shared/interface-locales.ts";
import { ReadHttpError, retryRead } from "./read-retry.ts";

export type LanguageScope = { projectId: string; sessionId: string };

/** A workspace owns one preference snapshot. Only an invalidation signal crosses tabs. */
export class LanguagePreferences {
  readonly extensions = observable.map<string, string>();
  private extensionRevision = 0;
  private readonly scope?: LanguageScope;

  constructor(scope?: LanguageScope) { this.scope = scope; }

  private async request<T>(method: "GET" | "PUT" | "PATCH" | "DELETE", body?: object, signal?: AbortSignal): Promise<T> {
    const query = this.scope ? `?projectId=${encodeURIComponent(this.scope.projectId)}` : "";
    const timeout = AbortSignal.timeout(8_000);
    const response = await fetch(`${interfacePreferenceEndpoint}${query}`, {
      method, credentials: "same-origin", cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        ...(this.scope && { "X-Pinory-Session": this.scope.sessionId }),
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new ReadHttpError(response.status, `Interface preference service: HTTP ${response.status}`);
    const result = await response.json();
    if (method !== "GET") {
      try { localStorage.setItem(interfaceLanguageSignalKey, `${Date.now()}:${Math.random()}`); } catch { /* optional storage */ }
    }
    return result;
  }

  adopt(state: InterfacePreferenceState) {
    ++this.extensionRevision;
    runInAction(() => this.extensions.replace(state.extensions ?? {}));
    return state;
  }

  async read(signal?: AbortSignal) {
    const revision = ++this.extensionRevision;
    const state = await retryRead(() => this.request<InterfacePreferenceState>("GET", undefined, signal), signal);
    if (!signal?.aborted && revision === this.extensionRevision) this.adopt(state);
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
