import { isAbsolute, relative, resolve } from "node:path";
import type { RunnerBackend } from "./types.ts";

export function executionProjectPath(projectDir: string | undefined, filesystem: "host" | "mapped"): string | undefined {
  if (!projectDir) return;
  if (filesystem === "host") return resolve(projectDir);
  return "/workspace";
}

/** Translate an execution path before a host file operation; this grants no access. */
export function hostProjectPath(projectDir: string, path: string): string | undefined {
  const root = executionProjectPath(projectDir, "mapped")!;
  if (path === root) return resolve(projectDir);
  if (!path.startsWith(root + "/") || path.includes("\0")) return;
  const segments = path.slice(root.length + 1).split("/").filter(Boolean);
  if (segments.some(part => part === "." || part === "..")) return;
  const hostPath = resolve(projectDir, ...segments);
  const rest = relative(resolve(projectDir), hostPath);
  if (rest === ".." || rest.startsWith("..\\") || rest.startsWith("../") || isAbsolute(rest)) return;
  return hostPath;
}

/** Convert a local file URL to a path without interpreting web URLs as files. */
export function localPathFromFileUrl(value: string): string | undefined {
  if (!/^file:\/\//i.test(value)) {
    return /^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value) ? undefined : value;
  }
  try {
    const url = new URL(value);
    let path = decodeURIComponent(url.pathname);
    if (url.hostname && url.hostname !== "localhost") path = `//${url.hostname}${path}`;
    if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    return path;
  } catch { return; }
}

export type HostFilePathResolution =
  | { kind: "host"; path: string }
  | { kind: "container-only"; path: string };

/** Resolve only a real project bind; other POSIX absolute paths stay in the container namespace. */
export function resolveHostFilePath(projectDir: string, path: string, filesystem: "host" | "mapped"): HostFilePathResolution {
  const local = localPathFromFileUrl(path);
  if (!local) return { kind: "container-only", path };
  if (filesystem === "host") return { kind: "host", path: local };
  const projectPath = hostProjectPath(projectDir, local);
  if (projectPath) return { kind: "host", path: projectPath };
  if (local.startsWith("/")) return { kind: "container-only", path: local };
  return { kind: "host", path: local };
}

export function buildEnvironment(requested: Record<string, string> | undefined, allowed: string[] | undefined, backend: RunnerBackend, projectDir?: string): NodeJS.ProcessEnv {
  const allow = new Set((allowed ?? [
    "PATH", "PATHEXT", "COMSPEC", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE",
    "APPDATA", "LOCALAPPDATA", "LANG", "LANGUAGE", "LC_ALL", "TERM", "CI", "NO_COLOR"
  ]).map(normalizeEnvironmentKey));
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && allow.has(normalizeEnvironmentKey(key)) && !isSecretEnvironmentName(key)) env[key] = value;
  }
  for (const [key, value] of Object.entries(requested ?? {})) {
    // Explicit variables approved in the capability snapshot may include a
    // broker token or a configured API key. They are distinct from inherited
    // host secrets, which are filtered in the loop above.
    if (allow.has(normalizeEnvironmentKey(key))) env[key] = value;
  }
  // Children started by an authorized worker inherit the same platform
  // controller (Job Object, cgroup/process group, or sandbox). Plugin-side
  // launchers use these markers to reject an unmanaged escape path.
  env.PINORY_RUNNER_MANAGED = "1";
  env.PINORY_RUNNER_BACKEND = backend;
  env.PINORY_REQUIRE_RUNNER = "1";
  if (projectDir) env.PINORY_PROJECT_DIR = projectDir;
  return env;
}

export function normalizeEnvironmentKey(key: string): string {
  return process.platform === "win32" ? key.toLowerCase() : key;
}

function isSecretEnvironmentName(name: string): boolean {
  return /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(name) || /PINORY.*BROKER/i.test(name);
}

