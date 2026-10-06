import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";

export type WebAccessSettings = {
  allowLocalHosts?: boolean;
  allowedHosts: string[];
  deniedHosts: string[];
};

export function localWebHosts(): string[] {
  const addresses = Object.values(networkInterfaces()).flatMap(entries => (entries ?? []).map(entry => (
    entry.family === "IPv6" ? `[${entry.address}]` : entry.address
  )));
  return [...new Set(["localhost", ".localhost", hostname().toLowerCase(), "127.0.0.1", "[::1]", ...addresses])];
}

export function readWebAccessSettings(filePath: string, localHosts = localWebHosts()): WebAccessSettings {
  let settings: unknown;
  try {
    settings = JSON.parse(readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`Cannot read Pinory web access settings from ${filePath}: ${String(error)}`);
    }
  }
  if (settings !== undefined && !isRecord(settings)) throw new Error("Pinory global settings.json must be an object");
  const pinoryValue = record(settings).pinory;
  if (pinoryValue !== undefined && !isRecord(pinoryValue)) throw new Error("pinory must be an object");
  const webValue = record(pinoryValue).web;
  if (webValue !== undefined && (typeof webValue !== "object" || webValue === null || Array.isArray(webValue))) {
    throw new Error("pinory.web must be an object");
  }
  const web = record(webValue);
  if (web.allowLocalHosts !== undefined && typeof web.allowLocalHosts !== "boolean") {
    throw new Error("pinory.web.allowLocalHosts must be a boolean");
  }
  return {
    allowLocalHosts: web.allowLocalHosts !== false,
    allowedHosts: [...new Set([
      ...(web.allowLocalHosts !== false ? localHosts : []),
      ...readHostPatterns(web.allowedHosts, "allowedHosts")
    ])],
    deniedHosts: readHostPatterns(web.deniedHosts, "deniedHosts")
  };
}

export function isWebHostAllowed(hostHeader: string | undefined, settings: WebAccessSettings): boolean {
  const host = parseHost(hostHeader);
  if (!host) return false;
  return !settings.deniedHosts.some(pattern => matchesHost(host, pattern))
    && (settings.allowedHosts.some(pattern => matchesHost(host, pattern))
      || settings.allowLocalHosts === true && isLocalWebHost(host));
}

function isLocalWebHost(host: string): boolean {
  // Published container ports use the host's address/name, which cannot be
  // discovered from the container's hostname or network interfaces. IP literals
  // cannot undergo DNS rebinding; short DNS names and reserved local namespaces
  // cover NAS names and mDNS without trusting arbitrary public DNS names.
  return isIP(host.startsWith("[") ? host.slice(1, -1) : host) !== 0
    || /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)
    || host.endsWith(".local") || host.endsWith(".home.arpa");
}

function matchesHost(host: string, pattern: string): boolean {
  return pattern === "*" || host === pattern || pattern.startsWith(".") && (
    host === pattern.slice(1) || host.endsWith(pattern)
  );
}

function parseHost(value: string | undefined): string | null {
  if (!value || /[\s\/@?#\\]/.test(value)) return null;
  try {
    return new URL(`http://${value}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

function readHostPatterns(value: unknown, key: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`pinory.web.${key} must be an array of host names`);
  return [...new Set(value.map(item => {
    if (typeof item !== "string") throw new Error(`pinory.web.${key} must contain only host names`);
    const pattern = item.trim().toLowerCase();
    if (pattern === "*") return pattern;
    const suffix = pattern.startsWith(".");
    const name = suffix ? pattern.slice(1) : pattern;
    const normalized = parseHost(name);
    if (!normalized || (name.startsWith("[") ? !name.endsWith("]") : name.includes(":"))) {
      throw new Error(`Invalid host pattern in pinory.web.${key}: ${item}`);
    }
    return `${suffix ? "." : ""}${normalized}`;
  }))];
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
