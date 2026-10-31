import { statSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { findAgentResource, type AgentResource } from "./agent-resources.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { hostProjectPath } from "./security/sandbox/environment.ts";

type ShellToken = { value: string; start: number; end: number; quote: string; operator?: boolean };

// Operand recognition for runtime preparation and path mapping, not a Shell sandbox.
export function commandTokens(command: string): ShellToken[] {
  const tokens: ShellToken[] = [];
  const pattern = /"(?:[^"\\]|\\.)*"|'[^']*'|[;&|()<>\n]|[^\s"';&|()<>]+/g;
  for (const match of command.matchAll(pattern)) {
    const raw = match[0], quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : "";
    tokens.push({ value: quote ? raw.slice(1, -1) : raw, start: match.index!, end: match.index! + raw.length, quote,
      operator: !quote && /^[;&|()<>\n]$/.test(raw) });
  }
  return tokens;
}

export function resolveShellPath(value: string, cwd: string, projectDir?: string): string | undefined {
  const expanded = value
    .replace(/^\$PWD(?=[\\/])/, cwd)
    .replace(/^\$\{PWD\}(?=[\\/])/, cwd)
    .replace(/^%CD%(?=[\\/])/, cwd);
  const local = commandPathValue(expanded);
  if (local === undefined) return undefined;
  return (projectDir ? hostProjectPath(projectDir, local) : undefined) ?? resolve(cwd, local);
}

export function maskCommandUrls(command: string): string {
  let masked = command;
  for (const token of commandTokens(command).reverse()) {
    if (token.operator) continue;
    const raw = command.slice(token.start, token.end);
    const value = raw.replace(/\b(?!file:)[a-z][a-z\d+.-]+:\/\/[^\s"'`<>|)]*/gi, text => " ".repeat(text.length));
    masked = masked.slice(0, token.start) + value + masked.slice(token.end);
  }
  return masked;
}

/** Locate program/read operands that need installed resource mounts. This grants no capability. */
export function agentCommandResourcePaths(command: string, cwd: string, resources: readonly AgentResource[], projectDir?: string): Array<{ path: string; start: number }> {
  const result: Array<{ path: string; start: number }> = [];
  let words: ShellToken[] = [];
  const collect = () => {
    if (!words.length) return;
    const program = words[0]!.value;
    const directPath = resolveShellPath(program, cwd, projectDir);
    const direct = directPath ? findAgentResource(resources, directPath, cwd) : undefined;
    if (direct?.executable && /\.(?:[cm]?js|ts|py|ps1|sh|exe|rb|pl|php|lua)$/i.test(program)) result.push({ path: directPath!, start: words[0]!.start });
    const interpreter = basename(program.replaceAll("\\", "/")).replace(/\.exe$/i, "").toLowerCase();
    if (/^(?:cat|head|tail|wc|ls|dir|type|get-content|get-childitem|rg|grep)$/.test(interpreter)) {
      for (const word of words.slice(1)) {
        const path = resolveShellPath(word.value, cwd, projectDir);
        if (!path) continue;
        const resource = findAgentResource(resources, path, cwd);
        if (!resource) continue;
        try {
          if (resource.executable && statSync(path).isDirectory() && !/^(?:ls|dir|get-childitem)$/.test(interpreter)) continue;
        } catch { continue; }
        result.push({ path, start: word.start });
      }
      return;
    }
    if (!/^(?:node|bun|deno|python[\d.]*|powershell|pwsh|bash|sh|ruby|perl|php|lua|rscript)$/.test(interpreter)) return;
    for (let i = 1; i < words.length; i++) {
      const value = words[i]!.value;
      if (/^(?:-[ce]|--(?:eval|command)|-command|-encodedcommand|--interactive)(?:=|$)/i.test(value)) return;
      if (/^-(?:executionpolicy|inputformat|outputformat)$/i.test(value)) { i++; continue; }
      if (value.startsWith("-")) continue;
      if (interpreter === "deno" && value === "run") continue;
      const path = resolveShellPath(value, cwd, projectDir);
      if (!path) return;
      const resource = findAgentResource(resources, path, cwd);
      if (resource?.executable && /\.(?:[cm]?js|ts|py|ps1|sh|rb|pl|php|lua|r)$/i.test(value)) result.push({ path, start: words[i]!.start });
      return;
    }
  };
  for (const token of commandTokens(maskCommandUrls(command))) {
    if (token.operator) { collect(); words = []; } else words.push(token);
  }
  collect();
  return result;
}

export function mapCommandResourcePaths(command: string, mounts: Array<{ source: string; target: string }>): string {
  let mapped = command;
  for (const token of commandTokens(command).reverse()) {
    if (token.operator) continue;
    const local = commandPathValue(token.value);
    if (!local || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(local)) continue;
    const mount = [...mounts].sort((a, b) => b.source.length - a.source.length || a.target.localeCompare(b.target))
      .find(item => isSameOrInsideDirectory(item.source, local));
    if (!mount) continue;
    const path = `${mount.target}/${relative(mount.source, local).replaceAll("\\", "/")}`.replace(/\/$/, "");
    const replacement = /^file:\/\//i.test(token.value) ? mappedFileUrl(path, token.value) : path;
    mapped = mapped.slice(0, token.start) + token.quote + replacement + token.quote + mapped.slice(token.end);
  }
  return mapped;
}

/** Resolve only local filesystem spellings; URLs remain data sent to a command. */
function commandPathValue(value: string): string | undefined {
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      let path = decodeURIComponent(url.pathname);
      if (url.hostname && url.hostname !== "localhost") path = `//${url.hostname}${path}`;
      if (/^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
      return path;
    } catch { return undefined; }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return undefined;
  return value;
}

function mappedFileUrl(path: string, original: string): string {
  const url = new URL(original);
  const encodedPath = path.split("/").map((part, index) => index === 0 ? "" : encodeURIComponent(part)).join("/");
  return `file://${encodedPath}${url.search}${url.hash}`;
}
