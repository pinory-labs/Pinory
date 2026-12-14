#!/usr/bin/env node
/**
 * Pinory's operator CLI.
 *
 * The CLI deliberately manages the host process and its deployment boundary.
 * It does not send chat messages, inspect every extension, or reuse browser
 * session cookies. Remote operation uses SSH to run fixed Compose or systemd
 * commands on the target; the target does not need this CLI installed.
 */
import { execFile, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import {
  closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync,
  writeFileSync, unlinkSync, watch
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(import.meta.url);
const defaultRoot = resolve(dirname(scriptPath), "..");
const packagePath = join(defaultRoot, "package.json");
const packageInfo = readJson(packagePath) ?? { name: "pinory", version: "unknown" };
export const CLI_VERSION = String(packageInfo.version ?? "unknown");
export const EXIT_USAGE = 2;

const commands = new Set(["status", "health", "doctor", "logs", "start", "stop", "restart", "account-status", "recover-owner", "version", "help"]);
const optionNames = new Set([
  "json", "follow", "quiet", "root", "home", "port", "host", "deployment",
  "compose-file", "service", "unit", "user-unit", "remote", "remote-root", "lines", "interval", "stderr", "timeout"
]);

export function parseArgs(argv) {
  const providedOptions = new Set();
  const options = {
    json: false, follow: false, quiet: false, stderr: false,
    root: defaultRoot, home: undefined, port: undefined, host: undefined,
    deployment: "auto", composeFile: undefined, service: "pinory", unit: undefined, remote: undefined,
    remoteRoot: undefined, lines: 200, interval: 1000, timeout: 120_000
  };
  const positional = [];
  let helpRequested = false, versionRequested = false;
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (!token.startsWith("-")) {
      positional.push(token);
      continue;
    }
    if (token === "-h" || token === "--help") {
      helpRequested = true;
      continue;
    }
    if (token === "-v" || token === "--version") {
      versionRequested = true;
      continue;
    }
    const raw = token.startsWith("--") ? token.slice(2) : token.slice(1);
    const equals = raw.indexOf("=");
    const name = (equals < 0 ? raw : raw.slice(0, equals)).trim();
    if (!optionNames.has(name)) throw usageError(`Unknown option: --${name}`);
    providedOptions.add(name);
    const inline = equals < 0 ? undefined : raw.slice(equals + 1);
    const read = () => inline ?? argv[++index];
    if (["json", "follow", "quiet", "stderr", "user-unit"].includes(name)) {
      if (inline !== undefined) throw usageError(`Option --${name} does not take a value`);
      options[name] = true;
      continue;
    }
    const value = read();
    if (value === undefined || value.startsWith("-")) throw usageError(`Missing value for --${name}`);
    if (name === "root") options.root = value;
    else if (name === "home") options.home = value;
    else if (name === "port") options.port = parsePort(value);
    else if (name === "host") options.host = validateHost(value);
    else if (name === "deployment") {
      if (!["auto", "windows", "docker", "systemd", "native"].includes(value))
        throw usageError("deployment must be auto, windows, docker, systemd, or native");
      options.deployment = value;
    } else if (name === "compose-file") options.composeFile = value;
    else if (name === "service") options.service = validateServiceName(value);
    else if (name === "unit") options.unit = validateUnit(value);
    else if (name === "remote") options.remote = validateSshTarget(value);
    else if (name === "remote-root") options.remoteRoot = validateRemotePath(value);
    else if (name === "lines") options.lines = parsePositiveInteger(value, "lines", 1, 10_000);
    else if (name === "interval") options.interval = parsePositiveInteger(value, "interval", 100, 60_000);
    else if (name === "timeout") options.timeout = parsePositiveInteger(value, "timeout", 100, 300_000);
  }
  let command = positional.shift() ?? "help";
  if (helpRequested) command = "help";
  else if (versionRequested) command = "version";
  if (!commands.has(command)) throw usageError(`Unknown command: ${command}`);
  if (command !== "help" && command !== "version" && positional.length)
    throw usageError(`Unexpected argument: ${positional[0]}`);
  if (providedOptions.has("remote-root") && !options.remote)
    throw usageError("--remote-root requires --remote");
  for (const name of ["follow", "stderr", "lines", "interval"]) {
    if (providedOptions.has(name) && command !== "logs")
      throw usageError(`--${name} is only supported with logs`);
  }
  if (providedOptions.has("interval") && !options.follow)
    throw usageError("--interval requires logs --follow");
  return {
    command: command === "health" ? "status" : command,
    args: positional,
    options,
    providedOptions
  };
}

// Only these service-manager operations cross the SSH boundary. The same argv
// are executed locally for an on-host operator. No target-side Pinory install.
function managerCommand(o, action) {
  if (o.deployment === "docker") {
    const base = ["docker", "compose", "-f", o.composeFile];
    const args = { config: ["config", "--quiet"], status: ["ps", "--status", "running", "--services", o.service],
      logs: ["logs", "--no-color", "--tail", String(o.lines), ...(o.follow ? ["--follow"] : []), o.service],
      start: ["up", "-d", "--no-deps", o.service], restart: ["restart", "--no-deps", o.service], stop: ["stop", o.service] };
    return [...base, ...args[action]];
  }
  const scope = o["user-unit"] ? ["--user"] : [];
  if (action === "logs") return ["journalctl", ...scope, "--no-pager", "-u", o.unit, "-n", String(o.lines),
    ...(o.follow ? ["--follow"] : []), ...(o.stderr ? ["-p", "err"] : [])];
  if (action === "config") return ["systemctl", ...scope, "show", "-p", "LoadState", "--value", o.unit];
  return ["systemctl", ...scope, "--no-ask-password", action === "status" ? "is-active" : action, o.unit];
}

function transport(o, argv, timeout = o.timeout) {
  if (!o.remote) return argv;
  return [sshClient(), "-T", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
    "-o", `ConnectTimeout=${Math.min(10, Math.max(1, Math.ceil(timeout / 1000)))}`, "--", o.remote, argv.map(shellQuote).join(" ")];
}

function sshClient() {
  if (process.env.PINORY_SSH) return process.env.PINORY_SSH;
  if (process.platform === "win32") {
    const dirs = (process.env.PATH ?? "").split(";").filter(Boolean);
    for (const dir of dirs) if (existsSync(join(dir, "ssh.exe"))) return join(dir, "ssh.exe");
    for (const dir of dirs) {
      const ssh = resolve(dir, "../usr/bin/ssh.exe");
      if (existsSync(join(dir, "git.exe")) && existsSync(ssh)) return ssh;
    }
  }
  return "ssh";
}

async function managedCommand(o, action, timeout = o.timeout) {
  const [file, ...args] = transport(o, managerCommand(o, action), timeout);
  return runFile(file, args, timeout);
}

async function managed(parsed, o) {
  const { command, providedOptions } = parsed;
  if (providedOptions.has("interval")) throw usageError("--interval applies only to local log files");
  if (o.deployment === "docker" && o.stderr) throw usageError("Compose does not provide a stderr-only log filter");
  if (providedOptions.has("home")) throw usageError("--home applies only to a directly launched Pinory installation");
  if (command === "logs") return managerLogs(o);
  if (command === "status" || command === "doctor") {
    const timeout = Math.min(5000, o.timeout);
    const [state, http, config] = await Promise.all([managedCommand(o, "status", timeout), probeHttp(o, timeout),
      command === "doctor" ? managedCommand(o, "config", timeout) : undefined]);
    const name = o.deployment === "docker" ? o.service : o.unit;
    const running = state.code === 0 && (o.deployment === "docker" ? state.stdout.split(/\r?\n/).includes(name) : state.stdout.trim() === "active");
    const service = { deployment: o.deployment, name, running, detail: state.stderr.trim() || `${name}: ${state.stdout.trim() || "not running"}` };
    const result = { ok: running && http.ready, deployment: o.deployment, remote: o.remote, url: localBaseUrl(o), service, http };
    if (config) {
      const valid = config.code === 0 && (o.deployment === "docker" || config.stdout.trim() === "loaded");
      result.checks = [{ name: "configuration", ok: valid, detail: config.stderr.trim() || (o.deployment === "docker" ? o.composeFile : config.stdout.trim()) },
        { name: "service", ok: running, detail: service.detail }, { name: "http", ok: http.ready, detail: http.detail }];
      result.ok &&= valid;
    }
    emit(result, o);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (!o.remote && o.deployment === "docker" && (command === "start" || command === "restart")) {
    const installed = readJson(join(o.root, "pinory-install.json"));
    if (installed?.deployment === "docker" && installed.image && installed.imageId) {
      // Classic stores report the config digest; containerd can report the manifest digest.
      const matchesImage = async () => {
        const result = await runFile("docker", ["image", "inspect", "--format", "{{.Id}}", installed.image], o.timeout);
        const digest = result.stdout.trim();
        return result.code === 0 && /^sha256:[a-f0-9]{64}$/.test(digest)
          && (digest === installed.imageId || digest === installed.imageConfigId);
      };
      if (!(await matchesImage())) {
        if (!o.quiet && !o.json) console.error("Loading the bundled Pinory image…");
        assertCommandSucceeded(await runFile("docker", ["load", "--input", join(o.root, "pinory-image.tar.gz")], Math.max(o.timeout, 600_000)), "load image");
        if (!(await matchesImage())) throw new Error("The imported image does not match this Pinory release");
      }
    }
  }
  const action = await managedCommand(o, command);
  assertCommandSucceeded(action, command);
  if (command !== "stop" && !(await waitForReady(o, o.timeout)))
    throw new Error(`${command} completed, but Pinory did not become ready within ${o.timeout} ms; check status and logs`);
  emit({ ok: true, deployment: o.deployment, remote: o.remote, action: command, detail: "completed" }, o);
}

async function managerLogs(o) {
  const [file, ...args] = transport(o, managerCommand(o, "logs"));
  if (!o.follow && o.json) {
    const result = await runFile(file, args, o.timeout);
    assertCommandSucceeded(result, "logs");
    return emit({ ok: true, deployment: o.deployment, remote: o.remote, lines: result.stdout.split(/\r?\n/).filter(Boolean) }, o);
  }
  const child = spawn(file, args, { stdio: ["ignore", o.json ? "pipe" : "inherit", "inherit"],
    windowsHide: true, ...(o.follow ? {} : { timeout: o.timeout }) });
  const state = { buffer: "", dropping: false };
  if (o.json) child.stdout.setEncoding("utf8").on("data", chunk => consumeJsonLogChunk(state, chunk, { remote: o.remote }));
  const terminate = () => child.kill();
  process.once("SIGTERM", terminate); process.once("SIGINT", terminate);
  try {
    const code = await new Promise((done, reject) => { child.once("error", reject); child.once("close", done); });
    if (state.buffer) writeJsonLogEvent({ remote: o.remote }, state.buffer);
    if (code !== 0) throw new Error(`Log command exited with ${code ?? "signal"}`);
  } finally { process.off("SIGTERM", terminate); process.off("SIGINT", terminate); }
}

export function usageError(message) {
  const error = new Error(message);
  error.code = "USAGE";
  return error;
}

function parsePort(value) {
  return parsePositiveInteger(value, "port", 1, 65_535);
}

function parsePositiveInteger(value, name, min, max) {
  if (!/^\d+$/.test(value)) throw usageError(`${name} must be an integer from ${min} to ${max}`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max)
    throw usageError(`${name} must be an integer from ${min} to ${max}`);
  return number;
}

function validateUnit(value) {
  if (!/^[A-Za-z0-9_.@:-]{1,128}$/.test(value)) throw usageError("unit contains unsupported characters");
  return value;
}

function validateServiceName(value) {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(value)) throw usageError("service contains unsupported characters");
  return value;
}

function validateHost(value) {
  if (!/^(?:[A-Za-z0-9_.-]+|\[[0-9A-Fa-f:.]+\])$/.test(value))
    throw usageError("host must be a hostname or IP address");
  return value;
}

function validateSshTarget(value) {
  if (!/^[A-Za-z0-9_.@:[\]-]{1,255}$/.test(value) || value.startsWith("-"))
    throw usageError("remote must be an SSH target such as user@host");
  return value;
}

function validateRemotePath(value) {
  if (!value || !value.startsWith("/") || value.includes("\0"))
    throw usageError("remote-root must be an absolute POSIX path");
  return value;
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; }
}

function resolvedOptions(options) {
  const root = resolve(options.root);
  const home = options.home ? resolve(root, options.home) : (process.env.PINORY_HOME
    ? resolve(root, process.env.PINORY_HOME)
    : join(root, "userdata"));
  const port = options.port ?? Number(process.env.PINORY_PORT || 30143);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw usageError("PINORY_PORT is invalid");
  const bindHost = options.host ?? process.env.PINORY_HOST ?? "0.0.0.0";
  return {
    ...options, root, home, port,
    host: bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost === "::" ? "::1" : bindHost,
    bindHost,
    composeFile: options.composeFile ? resolve(root, options.composeFile) : join(root, "docker-compose.yml"),
    unit: options.unit ?? process.env.PINORY_SYSTEMD_UNIT ?? "pinory.service",
    logs: join(home, "logs"),
    outLog: join(home, "logs", "server-current.out.log"),
    errLog: join(home, "logs", "server-current.err.log"),
    pidFile: join(home, ".pi", "pinory", "cli.pid")
  };
}

async function main(parsed) {
  if (parsed.command === "help") return printHelp(parsed.options.json);
  if (parsed.command === "version") return emit({ ok: true, version: CLI_VERSION, node: process.version }, parsed.options);
  const { providedOptions: flags } = parsed;
  let options;
  if (parsed.options.remote) {
    for (const name of ["root", "home", "host", "interval"]) if (flags.has(name)) throw usageError(`--${name} is local-only`);
    const o = parsed.options;
    options = { ...o, deployment: o.deployment === "auto" ? "docker" : o.deployment, host: "127.0.0.1", port: o.port ?? 30143,
      unit: o.unit ?? "pinory.service", composeFile: posix.resolve(o.remoteRoot ?? "/opt/pinory", o.composeFile ?? "docker-compose.yml") };
    if (!["docker", "systemd"].includes(options.deployment)) throw usageError("Remote SSH supports Docker Compose and systemd deployments");
  } else options = resolvedOptions(parsed.options);
  options.deployment = detectDeployment(options);
  if (["compose-file", "service", "remote-root"].some(k => flags.has(k)) && options.deployment !== "docker")
    throw usageError("--compose-file, --service and --remote-root require Docker Compose");
  if ((flags.has("unit") || flags.has("user-unit")) && options.deployment !== "systemd") throw usageError("--unit and --user-unit require systemd");
  if (['account-status','recover-owner'].includes(parsed.command)) return accountCommand(parsed.command,options,flags);
  if (["docker", "systemd"].includes(options.deployment)) return managed(parsed, options);
  if (parsed.command === "status") return status(options);
  if (parsed.command === "doctor") return doctor(options);
  if (parsed.command === "logs") return logs(options);
  if (parsed.command === "start") return serviceAction("start", options);
  if (parsed.command === "stop") return serviceAction("stop", options);
  if (parsed.command === "restart") return serviceAction("restart", options);
}

async function accountCommand(command,o,flags) {
  const recovery=command==='recover-owner', format=!recovery && o.json?['--json']:[];
  if(recovery && (o.json || !process.stdin.isTTY || !process.stdout.isTTY))throw usageError('Recovery requires an interactive terminal');
  let argv;
  if(o.deployment==='docker') {
    if(flags.has('home'))throw usageError('Compose uses the service data directory');
    argv=['docker','compose','-f',o.composeFile,'exec',...(recovery?[]:['-T']),o.service,'node',`/app/build/tools/${command}.js`,...format];
    if(o.remote)argv=recovery?[sshClient(),'-tt','-o','BatchMode=yes','-o','ClearAllForwardings=yes','-o','ForwardAgent=no','--',o.remote,argv.map(shellQuote).join(' ')]:transport(o,argv);
  } else {
    if(o.remote)throw usageError(`For systemd, open an SSH terminal and run pinory --deployment native --home <service-data-directory> ${command} on the host`);
    if(o.deployment==='systemd'&&!flags.has('home')&&!process.env.PINORY_HOME)throw usageError('Specify the service data directory with --home');
    argv=[process.execPath,join(o.root,'build','tools',command+'.js'),...format];
  }
  await new Promise((done,fail)=>{
    const child=spawn(argv[0],argv.slice(1),{stdio:recovery?'inherit':['ignore',o.quiet&&!o.json?'ignore':'inherit','inherit'],windowsHide:true,...(!recovery&&{timeout:o.timeout}),env:{...process.env,...(o.home && {PINORY_HOME:o.home})}});
    child.once('error',fail);child.once('exit',code=>code===0?done():fail(new Error(`${command} did not complete`)));
  });
}

function consumeJsonLogChunk(state, chunk, source) {
  let remaining = chunk;
  while (remaining.length) {
    if (state.dropping) {
      const end = remaining.indexOf("\n");
      if (end < 0) return;
      state.dropping = false;
      remaining = remaining.slice(end + 1);
      continue;
    }
    const end = remaining.indexOf("\n");
    if (end >= 0) {
      const line = (state.buffer + remaining.slice(0, end)).replace(/\r$/, "");
      writeJsonLogEvent(source, line.slice(0, 64_000), line.length > 64_000);
      state.buffer = "";
      remaining = remaining.slice(end + 1);
      continue;
    }
    state.buffer += remaining;
    if (state.buffer.length > 64_000) {
      writeJsonLogEvent(source, state.buffer.slice(0, 64_000), true);
      state.buffer = "";
      state.dropping = true;
    }
    return;
  }
}

function writeJsonLogEvent(source, line, truncated = false) {
  if (!line) return;
  process.stdout.write(JSON.stringify({ type: "log", ...source, line, ...(truncated ? { truncated: true } : {}) }) + "\n");
}

async function status(options) {
  const probeTimeout = Math.min(options.timeout, 5_000);
  const http = await probeHttp(options, probeTimeout);
  const service = await serviceStatus(options, http);
  const result = {
    ok: http.ready,
    version: CLI_VERSION,
    root: options.root,
    home: options.home,
    deployment: service.deployment,
    url: localBaseUrl(options),
    port: options.port,
    http,
    service,
    logs: { stdout: options.outLog, stderr: options.errLog }
  };
  emit(result, options);
  if (!result.ok) process.exitCode = 1;
}

async function doctor(options) {
  const checks = [];
  const check = (name, ok, detail, severity = ok ? "ok" : "error") => checks.push({ name, ok, severity, detail });
  const deployment = detectDeployment(options);
  check("installation", existsSync(options.root), options.root);
  if (!["docker", "container"].includes(deployment))
    check("package", Boolean(readJson(join(options.root, "package.json"))), join(options.root, "package.json"));
  check("data-home", existsSync(options.home), options.home, existsSync(options.home) ? "ok" : "warning");
  check("logs-directory", existsSync(options.logs), options.logs, existsSync(options.logs) ? "ok" : "warning");
  if (!["docker", "container"].includes(deployment))
    check("runtime", existsSync(join(options.root, "runtime")) || existsSync(join(options.root, "node_modules")),
      "runtime/ or node_modules/");
  const probeTimeout = Math.min(options.timeout, 5_000);
  const http = await probeHttp(options, probeTimeout);
  const service = await serviceStatus(options, http);
  check("service", service.running, service.detail, service.running ? "ok" : "warning");
  check("http", http.ready, http.detail, http.ready ? "ok" : "error");
  const result = {
    ok: checks.every(item => item.ok || item.severity === "warning"),
    version: CLI_VERSION, root: options.root, home: options.home, checks
  };
  emit(result, options);
  if (!result.ok) process.exitCode = 1;
}

async function serviceStatus(options, http) {
  const deployment = detectDeployment(options);
  if (deployment === "windows") {
    return { deployment, running: http.ready, detail: http.detail };
  }
  if (deployment === "native") {
    const record = readPidRecord(options.pidFile);
    const entrypoint = join(options.root, "build", "server", "server.js");
    const running = Boolean(record && await isOwnedProcess(record.pid, entrypoint));
    return { deployment, running, ...(running ? { pid: record.pid } : {}), detail: running ? `PID ${record.pid}` : "native Pinory process is not tracked by this CLI" };
  }
  if (deployment === "container") {
    let command = "";
    try { command = readFileSync("/proc/1/cmdline", "utf8").replaceAll("\0", " "); } catch { /* container runtime may hide proc */ }
    const running = command.includes("/app/build/server/server.js");
    return { deployment, running, detail: running ? "Pinory is the container's main process" : "container detected" };
  }
  return { deployment, running: false, detail: "no supported deployment detected" };
}

function detectDeployment(options) {
  if (options.deployment !== "auto") return options.deployment;
  const installed = readJson(join(options.root, "pinory-install.json"))?.deployment;
  if (["windows", "native", "docker"].includes(installed)) return installed;
  if (existsSync("/.dockerenv")) return "container";
  if (process.platform === "win32" && existsSync(join(options.root, "scripts", "start-pinory.ps1"))) return "windows";
  if (process.platform === "linux" && commandExists("systemctl") && process.env.PINORY_SYSTEMD_UNIT) return "systemd";
  if (existsSync(options.composeFile)) return "docker";
  return "native";
}

async function probeHttp(options, timeout = options.timeout) {
  const url = `${localBaseUrl(options)}api/auth/status`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let status, body;
    if (options.remote) {
      const [file, ...args] = transport(options, ["curl", "--disable", "--silent", "--show-error", "--noproxy", "*",
        "--max-time", String(timeout / 1000), "--max-filesize", "65536", "--write-out", "\n%{http_code}", url], timeout);
      const result = await runFile(file, args, timeout);
      assertCommandSucceeded(result, "remote readiness probe (requires curl)");
      const split = result.stdout.lastIndexOf("\n");
      status = Number(result.stdout.slice(split + 1));
      try { body = JSON.parse(result.stdout.slice(0, split)); } catch { /* wrong service */ }
    } else {
      const response = await fetch(url, { redirect: "manual", signal: controller.signal, headers: { accept: "application/json" } });
      status = response.status;
      try { body = await response.json(); } catch { /* wrong service */ }
    }
    const ready = status === 200 && body?.required === true &&
      typeof body.authenticated === "boolean" && typeof body.initialized === "boolean";
    return {
      reachable: true, status, ready, authRequired: ready ? !body.authenticated : undefined,
      detail: ready ? "Pinory authentication endpoint responded" : `HTTP ${status}: no Pinory readiness response`
    };
  } catch (error) {
    return { reachable: false, ready: false, detail: error?.name === "AbortError" ? "HTTP probe timed out" : String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

async function serviceAction(action, options) {
  const deployment = detectDeployment(options);
  if (deployment === "container")
    throw new Error(`This CLI is running inside a container. Manage its lifecycle from the Docker host with docker compose -f <compose-file> ${action} ${options.service}.`);
  if (action === "start" && (await probeHttp(options, Math.min(options.timeout, 5000))).ready) {
    return emit({ ok: true, action, changed: false, deployment, detail: "Pinory is already reachable" }, options);
  }
  let result;
  if (deployment === "windows") {
    const script = join(options.root, "scripts", `${action === "restart" ? "start" : action}-pinory.ps1`);
    const launcherEnv = {
      ...process.env,
      PINORY_HOME: options.home,
      PINORY_HOST: options.bindHost,
      PINORY_PORT: String(options.port),
      PINORY_OPEN_BROWSER: "0"
    };
    if (action === "restart") {
      const stopped = await runFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(options.root, "scripts", "stop-pinory.ps1")], options.timeout);
      assertCommandSucceeded(stopped, "stop");
    }
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script];
    result = action === "stop"
      ? await runFile("powershell.exe", args, options.timeout)
      : await startWindowsHost(args, options.timeout, launcherEnv);
  } else if (deployment === "native") {
    result = await nativeAction(action, options);
  } else throw new Error(`Unsupported deployment: ${deployment}`);
  if (result?.code && result.code !== 0) {
    assertCommandSucceeded(result, action);
  }
  if ((action === "start" || action === "restart") && deployment !== "native") {
    const ready = await waitForReady(options, options.timeout);
    if (!ready) throw new Error(`Pinory ${action} command completed, but the HTTP readiness check did not pass within ${options.timeout} ms`);
  }
  emit({ ok: true, action, changed: true, deployment, output: result?.stdout?.trim() || undefined }, options);
}

// A detached Windows server can retain PowerShell's stdout handle after the
// launcher exits. Startup is signalled by its exit code and the HTTP probe.
function startWindowsHost(args, timeout, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", args, {
      env, timeout, windowsHide: true, stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", text => { stderr = (stderr + text).slice(-64_000); });
    child.once("error", reject);
    child.once("close", code => resolve({
      code: code ?? 1, stderr: stderr || (child.killed ? "Timed out starting Pinory" : "")
    }));
  });
}

async function nativeAction(action, options) {
  if (process.platform === "win32")
    throw new Error("Use the Windows launcher deployment on Windows; native PID management is supported on Linux and macOS.");
  if (action === "stop" || action === "restart") {
    const record = readPidRecord(options.pidFile);
    const entrypoint = join(options.root, "build", "server", "server.js");
    const pid = record?.pid;
    if (pid === undefined || record.entrypoint !== resolve(entrypoint) || !(await isOwnedProcess(pid, entrypoint))) {
      if (action === "stop" || (await probeHttp(options, Math.min(options.timeout, 5000))).ready)
        throw new Error("No matching CLI-owned process; use the service manager that started this installation");
    } else {
      process.kill(pid, "SIGTERM");
      await waitForExit(pid, options.timeout);
      try { unlinkSync(options.pidFile); } catch { /* already removed */ }
    }
    if (action === "stop") return { stdout: "", stderr: "" };
  }
  const server = join(options.root, "build", "server", "server.js");
  if (!existsSync(server)) throw new Error(`Built server not found: ${server}`);
  mkdirSync(options.logs, { recursive: true });
  mkdirSync(dirname(options.pidFile), { recursive: true });
  const previous = readPidRecord(options.pidFile);
  if (previous && !isPidAlive(previous.pid)) unlinkSync(options.pidFile);
  const pidFd = openSync(options.pidFile, "wx", 0o600);
  let child;
  try {
    const stdout = openSync(options.outLog, "a"), stderr = openSync(options.errLog, "a");
    try {
      child = spawn(process.execPath, [server], {
        cwd: options.root,
        env: { ...process.env, PINORY_HOME: options.home, PINORY_HOST: options.bindHost, PINORY_PORT: String(options.port) },
        detached: true, stdio: ["ignore", stdout, stderr], windowsHide: true
      });
      await new Promise((done, reject) => { child.once("spawn", done); child.once("error", reject); });
    } finally { closeSync(stdout); closeSync(stderr); }
    writeFileSync(pidFd, JSON.stringify({ pid: child.pid, entrypoint: resolve(server) }) + "\n");
  } catch (error) {
    child?.kill(); unlinkSync(options.pidFile); throw error;
  } finally { closeSync(pidFd); }
  child.unref();
  if (!(await waitForReady(options, options.timeout))) {
    if (await isOwnedProcess(child.pid, server)) process.kill(child.pid, "SIGTERM");
    try { unlinkSync(options.pidFile); } catch { /* cleanup is best effort */ }
    throw new Error(`Pinory did not become ready within ${options.timeout} ms; inspect ${options.errLog}`);
  }
  return { stdout: `started PID ${child.pid}`, stderr: "" };
}

function assertCommandSucceeded(result, action) {
  if (!result || result.code === 0) return;
  const error = new Error(result.stderr || result.stdout || `${action} failed`);
  error.code = result.code;
  throw error;
}

async function waitForReady(options, timeout) {
  const deadline = Date.now() + timeout;
  do {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    if ((await probeHttp(options, Math.min(options.timeout, remaining))).ready) return true;
    await delay(Math.min(250, Math.max(0, deadline - Date.now())));
  } while (Date.now() < deadline);
  return false;
}

async function logs(options) {
  if (detectDeployment(options) === "container")
    throw new Error("Container logs are managed by Docker. Run docker compose logs --tail 200 --follow <service> on the Docker host.");
  const files = options.stderr ? [options.errLog] : [options.outLog, options.errLog];
  if (options.follow) {
    await followLogs(files, options);
    return;
  }
  const snapshot = files.map(path => ({ path, text: tail(path, options.lines).text.replace(/\r?\n$/, "") }));
  if (options.json) {
    emit({ ok: true, files: snapshot.map(({path, text}) => ({ path, lines: text ? text.split(/\r?\n/) : [] })) }, options);
  } else process.stdout.write(snapshot.map(({path, text}) => `${path}\n${text}\n`).join(""));
}

async function followLogs(files, options) {
  const states = new Map();
  const fresh = () => ({ buffer: "", dropping: false, decoder: new StringDecoder("utf8") });
  const output = (path, state, text) => {
    if (options.json) consumeJsonLogChunk(state, text, { path });
    else if (text) process.stdout.write(text);
  };
  for (const path of files) {
    const state = fresh(), initial = tail(path, options.lines);
    state.offset = initial.offset;
    states.set(path, state);
    output(path, state, initial.text);
  }
  const readNew = () => {
    for (const [path, state] of states) {
      const next = readAppend(path, state.offset);
      if (next.reset) {
        output(path, state, state.decoder.end());
        if (options.json && state.buffer) writeJsonLogEvent({ path }, state.buffer);
        Object.assign(state, fresh());
      }
      state.offset = next.offset;
      if (next.bytes?.length) output(path, state, state.decoder.write(next.bytes));
    }
  };
  readNew();
  const watchers = [...new Set(files.map(path => dirname(path)))].flatMap(path => { try { return [watch(path, readNew)]; } catch { return []; } });
  try {
    while (true) { await delay(options.interval); readNew(); }
  } finally {
    for (const watcher of watchers) watcher?.close();
  }
}

function tail(path, lines) {
  const fd = safeOpen(path);
  if (fd === undefined) return { text: "" };
  try {
    const { size, dev, ino } = fstatSync(fd);
    const start = Math.max(0, size - 2_000_000);
    const buffer = Buffer.alloc(size - start);
    const count = buffer.length ? readSync(fd, buffer, 0, buffer.length, start) : 0;
    let text = buffer.toString("utf8", 0, count);
    if (start > 0) { const end = text.indexOf("\n"); text = end < 0 ? "" : text.slice(end + 1); }
    const terminated = text.endsWith("\n");
    text = text.replace(/\r?\n$/, "").split(/\r?\n/).slice(-lines).join("\n") + (terminated ? "\n" : "");
    return { text, offset: { dev, ino, size: start + count } };
  } finally { closeSync(fd); }
}

function safeOpen(path) {
  try { return openSync(path, "r"); } catch { return undefined; }
}

function readAppend(path, previous) {
  const fd = safeOpen(path);
  if (fd === undefined) return { offset: undefined, reset: Boolean(previous) };
  try {
    const stat = fstatSync(fd);
    const rotated = previous && (previous.dev !== stat.dev || previous.ino !== stat.ino || previous.size > stat.size);
    const from = Math.max(rotated ? 0 : previous?.size ?? 0, stat.size - 2_000_000);
    const buffer = Buffer.alloc(Math.max(0, stat.size - from));
    const count = buffer.length ? readSync(fd, buffer, 0, buffer.length, from) : 0;
    return { offset: { dev: stat.dev, ino: stat.ino, size: from + count }, bytes: buffer.subarray(0,count), reset: rotated };
  } finally { closeSync(fd); }
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function readPidRecord(path) {
  try {
    const record = JSON.parse(readFileSync(path, "utf8"));
    return Number.isSafeInteger(record.pid) && record.pid > 0 && typeof record.entrypoint === "string" ? record : undefined;
  } catch { return undefined; }
}

async function isOwnedProcess(pid, entrypoint) {
  if (!isPidAlive(pid)) return false;
  if (process.platform === "linux") {
    try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[1] === resolve(entrypoint); }
    catch { return false; }
  }
  if (process.platform === "darwin") {
    try {
      const result = await runFile("ps", ["-p", String(pid), "-o", "command="], 2000);
      return result.code === 0 && result.stdout.trim() === `${process.execPath} ${resolve(entrypoint)}`;
    } catch { return false; }
  }
  return false;
}

async function waitForExit(pid, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline && isPidAlive(pid)) await delay(100);
  if (isPidAlive(pid)) throw new Error(`PID ${pid} did not stop within ${timeout} ms; its tracking record was retained`);
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`;
}

function localBaseUrl(options) {
  const host = options.host.includes(":") && !options.host.startsWith("[") ? `[${options.host}]` : options.host;
  return `http://${host}:${options.port}/`;
}

function commandExists(command) {
  const path = process.platform === "win32" ? process.env.Path?.split(";") : process.env.PATH?.split(":");
  return Boolean(path?.some(directory => existsSync(join(directory, process.platform === "win32" ? `${command}.exe` : command))));
}

async function runFile(file, args, timeout, env) {
  try {
    const result = await execFileAsync(file, args, { timeout, ...(env ? { env } : {}), windowsHide: true, maxBuffer: 2_000_000 });
    return { code: 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch (error) {
    return { code: Number.isInteger(error?.code) ? error.code : 1,
      stdout: String(error?.stdout ?? ""), stderr: String(error?.stderr || (error?.killed ? `Timed out running ${file}` : error?.message) || error) };
  }
}

function emit(value, options) {
  if (options.json) {
    process.stdout.write(JSON.stringify(value, null, 2) + "\n");
  } else if (!options.quiet) {
    printHuman(value);
  }
  return value;
}

function printHuman(value) {
  if (value.version && !value.checks && !value.service && !value.http) {
    console.log(`Pinory ${value.version} (${value.node})`);
    return;
  }
  if (value.checks) {
    console.log(`Pinory doctor: ${value.ok ? "OK" : "FAILED"}`);
    for (const item of value.checks) console.log(`${item.ok ? "✓" : item.severity === "warning" ? "!" : "✗"} ${item.name}: ${item.detail}`);
    return;
  }
  if (value.action) {
    console.log(`${value.action}: ${value.detail ?? (value.changed ? "completed" : "already running")}`);
    return;
  }
  console.log(`Pinory ${value.ok ? "reachable" : "unavailable"} · ${value.deployment} · ${value.url}`);
  console.log(`HTTP: ${value.http?.detail ?? "unknown"}`);
  console.log(`Service: ${value.service?.detail ?? "unknown"}`);
  if (value.logs?.stdout) console.log(`Logs: ${value.logs.stdout}`);
}

function printHelp(json = false) {
  const help = {
    usage: "pinory [global options] <command>",
    commands: {
      status: "Fast read-only host and HTTP status (health is an alias)",
      doctor: "Read-only local deployment checks",
      logs: "Show host logs; use --follow to tail them",
      start: "Start the detected deployment",
      stop: "Stop the detected deployment",
      restart: "Restart the detected deployment",
      'recover-owner': 'Reset local sign-in interactively on the host or over SSH with Docker Compose',
      'account-status': 'Inspect sign-in mode, identity database and account binding without changing them',
      version: "Print Pinory and Node versions"
    },
    options: [
      "--help", "--version", "--json", "--quiet", "--root <path>", "--home <path>", "--host <host>", "--port <n>",
      "--deployment <auto|windows|docker|systemd|native>", "--compose-file <path>", "--service <name>", "--unit <name>", "--user-unit",
      "--remote <user@host>", "--remote-root </opt/pinory>", "--lines <n>", "--follow", "--stderr", "--timeout <ms>"
    ],
    examples: [
      "pinory status",
      "pinory doctor --json",
      "pinory logs --follow",
      "pinory --remote admin@nas --remote-root /srv/pinory status --json",
      "pinory --deployment docker restart"
    ]
  };
  if (json) process.stdout.write(JSON.stringify(help, null, 2) + "\n");
  else {
    console.log(help.usage);
    for (const [name, description] of Object.entries(help.commands)) console.log(`  ${name.padEnd(9)} ${description}`);
    console.log("\nGlobal options: " + help.options.join(", "));
    console.log("\nExamples:\n  " + help.examples.join("\n  "));
  }
}

if (process.argv[1] && scriptPath === realpathSync(process.argv[1])) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    await main(parsed);
  } catch (error) {
    const code = error?.code === "USAGE" ? EXIT_USAGE : 1;
    if (parsedJson(process.argv.slice(2))) console.log(JSON.stringify({ ok: false, error: { type: code === EXIT_USAGE ? "cli_error" : "runtime_error", message: String(error?.message ?? error) } }));
    else console.error(`pinory: ${String(error?.message ?? error)}`);
    process.exitCode = code;
  }
}

function parsedJson(argv) {
  return argv.includes("--json") || argv.some(value => value.startsWith("--json="));
}
