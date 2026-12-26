import type { AuthStatus } from "../../shared/identity.ts";
import type { WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme.ts";
import type { WorkspacePreset, WorkspaceThemeScope } from "../../shared/workspace-presentation.ts";
import { workspacePresentationApi } from "../../shared/workspace-routes.ts";
import { workspaceThemeDataApi, type ThemeData, type ThemeDataSnapshot } from "../../shared/workspace-theme-data.ts";
import { ReadHttpError } from "./read-retry.ts";

export const workspaceDeviceKey = "pinory.workspace.device";
export const workspaceRevisionKey = "pinory.workspace.revision";

export class WorkspacePresentationError extends ReadHttpError {
  readonly replaceThemeKey?: string;
  constructor(status: number, message: string, replaceThemeKey?: string) {
    super(status, message);
    this.replaceThemeKey = replaceThemeKey;
  }
}

export function readWorkspaceDevice(): string | undefined {
  try {
    const stored = localStorage.getItem(workspaceDeviceKey);
    if (stored && /^[a-f0-9]{32}$/.test(stored)) return stored;
    // Works on plain HTTP LAN installations as well.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(workspaceDeviceKey, id);
    return id;
  } catch {
    return undefined;
  }
}

type Request =
  | { action: "boot" | "reset" | "list" }
  | { action: "finish"; revision: string; token: string; ready: boolean }
  | { action: "preview"; scope: WorkspaceThemeScope }
  | { action: "activate"; revision: string | null; preset: WorkspacePreset; themeKey?: string; preferences?: WorkspaceThemePreferences; scope: WorkspaceThemeScope; globalRevision?: string | null }
  | { action: "scope"; scope: WorkspaceThemeScope; revision: string | null; globalRevision?: string | null }
  | { action: "reject"; revision: string | null }
  | { action: "remove"; themeKey: string };

async function workspaceRequest(status: AuthStatus, device: string, projectId: string | undefined, path: string, init: RequestInit): Promise<Response> {
  const response = await fetch(path, {
    ...init, cache: "no-store", signal: init.signal ?? AbortSignal.timeout(4_000),
    headers: {
      ...init.headers, "X-Pinory-Workspace-Device": device,
      "X-Pinory-Workspace-Project": projectId ?? "",
      "X-Pinory-Session": status.session?.id ?? "",
    },
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string; replaceThemeKey?: string } | null;
    throw new WorkspacePresentationError(response.status, data?.error ?? `HTTP ${response.status}`, data?.replaceThemeKey);
  }
  return response;
}

export async function workspacePresentation<T>(status: AuthStatus, device: string, projectId: string | undefined, body: Request): Promise<T> {
  const response = await workspaceRequest(status, device, projectId, workspacePresentationApi, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return response.json() as Promise<T>;
}

export async function installWorkspaceTheme(status: AuthStatus, device: string, projectId: string | undefined, file: File,
  replace?: string, layer: "global" | "project" = "project"): Promise<{ installed: string; layer: "global" | "project" }> {
  const response = await workspaceRequest(status, device, projectId, workspacePresentationApi, {
    method: "POST", headers: { "Content-Type": "application/zip", "X-Pinory-Theme-Layer": layer,
      ...(replace && { "X-Pinory-Theme-Replace": replace }) },
    body: file, signal: AbortSignal.timeout(25_000),
  });
  return response.json();
}

export type WorkspaceThemeDataTransport = (projectId: string, signal: AbortSignal, change?: ThemeDataSnapshot) => Promise<ThemeDataSnapshot>;

export async function workspaceThemeData(status: AuthStatus, device: string, theme: string, projectId: string,
  signal: AbortSignal, change?: { revision: string | null; data: ThemeData }): Promise<ThemeDataSnapshot> {
  const response = await workspaceRequest(status, device, projectId, workspaceThemeDataApi, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change ? { action: "save", projectId, theme, ...change } : { action: "read", projectId, theme }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
  });
  return response.json();
}

export async function readWorkspaceThemeResource(status: AuthStatus, device: string, projectId: string | undefined,
  key: string, path?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ themeKey: key });
  if (path) query.set("asset", path);
  const response = await workspaceRequest(status, device, projectId, `${workspacePresentationApi}?${query}`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6_000)]) : AbortSignal.timeout(20_000),
  });
  return response.blob();
}

export function announceWorkspaceRevision(status: AuthStatus, revision: string, projectId?: string, global = false, themeKey?: string) {
  try { localStorage.setItem(workspaceRevisionKey, JSON.stringify([status.user?.userId, revision, projectId, global, themeKey])); }
  catch { /* Server compare-and-swap remains authoritative. */ }
}
