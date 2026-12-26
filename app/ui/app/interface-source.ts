import { interfaceLocaleEndpoint, workspaceLocaleEndpoint, type InterfaceCatalogs } from "../../shared/interface-locales.ts";
import { ReadHttpError, retryRead } from "./read-retry.ts";
import startup from "../../../resources/locales/en/startup.json";
import common from "../../../resources/locales/en/common.json";
import errors from "../../../resources/locales/en/errors.json";
import settings from "../../../resources/locales/en/settings.json";
import chat from "../../../resources/locales/en/chat.json";
import workspace from "../../../resources/locales/en/workspace.json";

// Keep the interface readable before the server's layered dictionary arrives.
export const initialCatalogs: InterfaceCatalogs = { names: { en: "English" }, catalogs: { en: {
  language: "en", sourceVersion: "entry", messages: { ...startup, ...common, ...errors, ...settings, ...chat, ...workspace },
} } };

export async function fetchCatalogs(tags: readonly string[], scope?: { projectId: string; sessionId: string }, signal?: AbortSignal): Promise<InterfaceCatalogs> {
  const query = new URLSearchParams(tags.slice(0, 8).map(tag => ["language", tag]));
  if (scope) query.set("projectId", scope.projectId);
  return retryRead(async () => {
    const timeout = AbortSignal.timeout(8_000);
    const response = await fetch(`${scope ? workspaceLocaleEndpoint : interfaceLocaleEndpoint}?${query}`, {
      cache: "no-cache", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: scope ? { "X-Pinory-Session": scope.sessionId } : undefined,
    });
    if (!response.ok) throw new ReadHttpError(response.status, `Language service: HTTP ${response.status}`);
    return response.json();
  }, signal);
}
