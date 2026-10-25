import { fileURLToPath } from "node:url";
import { statSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { findAgentResource, type AgentResource } from "./agent-resources.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";

type ShellToken = { value: string; start: number; end: number; quote: string; operator?: boolean };

// Operand recognition for the early mistake guard and host path mapping, not a Shell sandbox.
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

export function commandPathCandidates(command: string): Array<{ path: string; start: number }> {
  const masked = maskCommandUrls(command);
  const paths: Array<{ path: string; start: number }> = [];
  for (const token of commandTokens(masked)) {
    if (token.operator) continue;
    if (/^file:\/\//i.test(token.value)) {
      try { paths.push({ path: fileURLToPath(token.value), start: token.start }); } catch { paths.push({ path: token.value, start: token.start }); }
      continue;
    }
    if (token.quote && /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(token.value)) {
      paths.push({ path: token.value, start: token.start }); continue;
    }
    const pattern = /(?<![\w])(?:[A-Za-z]:[\\/][^\s"'`<>|;&)]*|\\\\[^\s"'`<>|;&)]*|(?<![\w:])\/[^\s"'`<>|;&)]*)/g;
    for (const match of token.value.matchAll(pattern)) {
      const path = match[0].replace(/[,.]+$/g, "");
      if (path.startsWith("/") && !path.startsWith("//") && !path.includes("/", 1) && !path.includes(".", 1)) continue;
      paths.push({ path, start: token.start + match.index! });
    }
  }
  return paths;
}

/** Only a program operand may use an external Skill resource, never arbitrary output arguments. */
export function agentCommandResourcePaths(command: string, cwd: string, resources: readonly AgentResource[]): Array<{ path: string; start: number }> {
  const result: Array<{ path: string; start: number }> = [];
  let words: ShellToken[] = [];
  const collect = () => {
    if (!words.length) return;
    const program = words[0]!.value;
    const direct = findAgentResource(resources, program, cwd);
    if (direct?.executable && /\.(?:[cm]?js|ts|py|ps1|sh|exe|rb|pl|php|lua)$/i.test(program)) result.push({ path: resolve(cwd, program), start: words[0]!.start });
    const interpreter = basename(program.replaceAll("\\", "/")).replace(/\.exe$/i, "").toLowerCase();
    if (/^(?:cat|head|tail|wc|ls|dir|type|get-content|get-childitem|rg|grep)$/.test(interpreter)) {
      for (const word of words.slice(1)) {
        const resource = findAgentResource(resources, word.value, cwd);
        if (!resource) continue;
        try {
          if (resource.executable && statSync(resolve(cwd, word.value)).isDirectory() && !/^(?:ls|dir|get-childitem)$/.test(interpreter)) continue;
        } catch { continue; }
        result.push({ path: resolve(cwd, word.value), start: word.start });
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
      const resource = findAgentResource(resources, value, cwd);
      if (resource?.executable && /\.(?:[cm]?js|ts|py|ps1|sh|rb|pl|php|lua|r)$/i.test(value)) result.push({ path: resolve(cwd, value), start: words[i]!.start });
      return;
    }
  };
  for (const token of commandTokens(command)) {
    if (token.operator) { collect(); words = []; } else words.push(token);
  }
  collect();
  return result;
}

export function mapCommandResourcePaths(command: string, mounts: Array<{ source: string; target: string }>): string {
  let mapped = command;
  for (const token of commandTokens(command).reverse()) {
    if (token.operator || !/^(?:[a-z]:[\\/]|\/)/i.test(token.value)) continue;
    const mount = mounts.find(item => isSameOrInsideDirectory(item.source, token.value));
    if (!mount) continue;
    const path = `${mount.target}/${relative(mount.source, token.value).replaceAll("\\", "/")}`.replace(/\/$/, "");
    mapped = mapped.slice(0, token.start) + token.quote + path + token.quote + mapped.slice(token.end);
  }
  return mapped;
}
