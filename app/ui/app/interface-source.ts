import { interfaceLocaleEndpoint, workspaceLocaleEndpoint, type InterfaceCatalogs, type InterfacePreferenceState } from "../../shared/interface-locales.ts";

declare global {
  interface Window {
    pinoryLocaleBoot?: Promise<InterfaceCatalogs | null>;
    pinoryLocalePreferenceBoot?: Promise<InterfacePreferenceState | null>;
  }
}

export async function fetchCatalogs(tags: readonly string[], scope?: { projectId: string; sessionId: string }, signal?: AbortSignal): Promise<InterfaceCatalogs> {
  const query = new URLSearchParams(tags.slice(0, 8).map(tag => ["language", tag]));
  if (scope) query.set("projectId", scope.projectId);
  const timeout = AbortSignal.timeout(8000);
  const response = await fetch(`${scope ? workspaceLocaleEndpoint : interfaceLocaleEndpoint}?${query}`, {
    cache: scope ? "no-store" : "no-cache", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: scope ? { "X-Pinory-Session": scope.sessionId } : undefined,
  });
  if (!response.ok) throw new Error(`Language service: HTTP ${response.status}`);
  return response.json();
}

async function bootstrap() {
  const preferenceState = await window.pinoryLocalePreferenceBoot?.catch(() => null);
  delete window.pinoryLocalePreferenceBoot;
  const loaded = await window.pinoryLocaleBoot;
  delete window.pinoryLocaleBoot;
  if (loaded?.catalogs.en) return { catalogs: loaded, preference: preferenceState ?? undefined };
  const preference = preferenceState?.preference;
  try {
    return {
      catalogs: await fetchCatalogs(preference === "system" ? navigator.languages : [preference ?? "en"]),
      preference: preferenceState ?? undefined,
    };
  }
  catch (error) {
    const retry = document.querySelector<HTMLButtonElement>("[data-boot-retry]");
    if (retry) {
      retry.hidden = false;
      retry.onclick = () => location.reload();
    }
    throw error;
  }
}
const boot = await bootstrap();
export const initialCatalogs = boot.catalogs;
export const initialInterfacePreference = boot.preference;
