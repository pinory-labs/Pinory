import { access, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { captureReviewBefore, restoreReviewFile, reviewByteLimit } from "./review-file-undo.ts";
import { nativeFileChunks } from "./native-file-chunks.ts";

const policyArgument = process.argv[2];
if (!policyArgument) throw new Error("Filesystem worker policy is missing");
const policy = JSON.parse(Buffer.from(policyArgument, "base64url").toString("utf8"));
if (!policy || !Array.isArray(policy.roots) || policy.roots.some(root => typeof root !== "string") || typeof policy.writable !== "boolean")
  throw new Error("Filesystem worker policy is invalid");

const api = path;
const roots = [...new Set(policy.roots.map(root => api.resolve(root)))];
const maximumEntries = 10_000;
const maximumTextBytes = 32 * 1024 * 1024;
const maximumImageBytes = 23 * 1024 * 1024;

function inside(root, target) {
  const relative = api.relative(root, target);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${api.sep}`) && !api.isAbsolute(relative);
}

async function realCandidate(target) {
  let current = target;
  const tail = [];
  while (true) {
    try {
      const resolved = await realpath(current);
      return api.resolve(resolved, ...tail.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
      const parent = api.dirname(current);
      if (parent === current) throw error;
      tail.push(api.basename(current));
      current = parent;
    }
  }
}

async function authorizePath(value, { write = false } = {}) {
  if (typeof value !== "string" || !api.isAbsolute(value) || value.includes("\0")) throw new Error("Path must be absolute");
  if (write && !policy.writable) throw Object.assign(new Error("Write access was not authorized"), { code: "EACCES" });
  const target = api.resolve(value);
  const candidates = roots.filter(root => inside(root, target));
  for (const root of candidates) {
    try {
      const [realRoot, realTarget] = await Promise.all([realCandidate(root), realCandidate(target)]);
      if (inside(api.resolve(realRoot), realTarget)) return target;
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
    }
  }
  throw Object.assign(new Error("Path is outside the authorized filesystem roots"), { code: "EACCES" });
}

function globRegex(pattern) {
  const normalized = String(pattern).replaceAll("\\", "/");
  let source = "^";
  for (let index = 0; index < normalized.length; index++) {
    const char = normalized[index];
    if (char === "*" && normalized[index + 1] === "*") {
      index++;
      if (normalized[index + 1] === "/") { index++; source += "(?:.*/)?"; }
      else source += ".*";
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  return new RegExp(source + "$");
}

function ignored(relativePath, patterns = []) {
  const value = relativePath.replaceAll("\\", "/");
  return patterns.some(pattern => {
    const normalized = String(pattern).replaceAll("\\", "/");
    return globRegex(normalized).test(value) || normalized.startsWith("**/") && globRegex(normalized.slice(3)).test(value);
  });
}

async function filesUnder(root, { ignore = [], limit = maximumEntries } = {}) {
  const start = await authorizePath(root);
  const details = await stat(start);
  if (!details.isDirectory()) return [start];
  const results = [];
  const pending = [start];
  while (pending.length && results.length < Math.min(maximumEntries, limit)) {
    const directory = pending.pop();
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const item = api.join(directory, entry.name);
      const relative = api.relative(start, item).replaceAll("\\", "/");
      if (ignored(relative, ignore)) continue;
      if (entry.isDirectory()) pending.push(item);
      else if (entry.isFile()) results.push(item);
      if (results.length >= Math.min(maximumEntries, limit)) break;
    }
  }
  return results.sort();
}

async function run(request) {
  const operation = request.operation;
  const target = await authorizePath(request.path, { write: ["mkdir","writeFile","editText","undoWrite"].includes(operation) });
  if (operation === "access") { await access(target); return true; }
  if (operation === "readText" || operation === "editText") return runTextTool(operation, target, request);
  if (operation === "readImage") {
    const image = await readToolBuffer(target, maximumImageBytes);
    return image.toString("base64");
  }
  if (operation === "writeFile") {
    if (typeof request.content !== "string") throw new TypeError("Text content is required");
    const content = request.content;
    await mkdir(api.dirname(target), { recursive: true });
    const before = policy.projectRoot && request.checkpoint && Buffer.byteLength(content) <= reviewByteLimit
      ? captureReviewBefore(policy.projectRoot, target) : undefined;
    await writeFile(target, content, "utf8");
    return request.checkpoint ? { before } : true;
  }
  if(operation==="undoWrite" && policy.projectRoot){restoreReviewFile(policy.projectRoot,target,request.before,request.expected);return true;}
  if (operation === "mkdir") { await mkdir(target, { recursive: true }); return true; }
  if (operation === "stat") return { isDirectory: (await stat(target)).isDirectory() };
  if (operation === "readdir") {
    const entries = await readdir(target, { withFileTypes: true });
    return entries.map(entry => ({ name: entry.name, isDirectory: entry.isDirectory() }));
  }
  if (operation === "glob") {
    const pattern = globRegex(request.pattern ?? "**");
    const ignore = Array.isArray(request.ignore) ? request.ignore : [];
    const limit = Number.isSafeInteger(request.limit) && request.limit > 0 ? request.limit : maximumEntries;
    const files = await filesUnder(target, { ignore, limit });
    return files.filter(file => pattern.test(api.relative(target, file).replaceAll("\\", "/"))).slice(0, limit);
  }
  if (operation === "grep") return await grep(target, request);
  throw Object.assign(new Error(`Unsupported filesystem operation: ${operation}`), { code: "EINVAL" });
}

async function readToolBuffer(file, budget) {
  const info = await stat(file);
  const tooLarge = () => Object.assign(new Error("This tool cannot return or edit the whole file in memory; use a native command to process it."), { code: "EFBIG" });
  if (info.isFile() && info.size > budget) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of nativeFileChunks(file)) {
    size += chunk.length;
    if (size > budget) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function runTextTool(operation, target, request) {
  const { createReadToolDefinition, createEditToolDefinition } = await import("./agent-filesystem-text-tools.ts");
  const cwd = policy.projectRoot ?? process.cwd();
  const label = typeof request.label === "string" ? request.label : api.relative(cwd, target);
  // Pi's path is for tool output. Every actual operation uses the authorized target.
  const operations = {
    access: () => access(target),
    readFile: () => readToolBuffer(target, maximumTextBytes),
  };
  if (operation === "readText") {
    const tool = createReadToolDefinition(cwd, {
      operations: { ...operations, createReadStream: (_path, options) => nativeFileChunks(target, options) },
    });
    return { result: await tool.execute(String(request.id), { path: label, offset: request.offset, limit: request.limit }) };
  }
  let before, after;
  const tool = createEditToolDefinition(cwd, { operations: { ...operations, writeFile: async (_path, content) => {
    await authorizePath(target, { write: true });
    if (policy.projectRoot && request.checkpoint && Buffer.byteLength(content) <= reviewByteLimit) {
      before = captureReviewBefore(policy.projectRoot, target);
      if (before !== undefined) after = content;
    }
    await writeFile(target, content, "utf8");
  } } });
  const result = await tool.execute(String(request.id), { path: label, edits: request.edits });
  return { result, before, after };
}

async function grep(target, request) {
  const details = await stat(target);
  const pattern = String(request.pattern ?? "");
  const expression = new RegExp(request.literal ? pattern.replace(/[|\\{}()[\]^$+?.]/g, "\\$&") : pattern,
    request.ignoreCase ? "i" : "");
  const glob = request.glob ? globRegex(request.glob) : undefined;
  const files = details.isDirectory() ? await filesUnder(target, { limit: maximumEntries }) : [target];
  const limit = Number.isSafeInteger(request.limit) && request.limit > 0 ? Math.min(request.limit, maximumEntries) : 100;
  const context = Number.isSafeInteger(request.context) && request.context > 0 ? Math.min(request.context, 20) : 0;
  const output = [];
  let count = 0;
  let limitReached = false;
  for (const file of files) {
    const relative = details.isDirectory() ? api.relative(target, file).replaceAll("\\", "/") : api.basename(file);
    if (glob && !glob.test(relative)) continue;
    const content = await readFile(file);
    if (content.includes(0) || content.byteLength > maximumTextBytes) continue;
    const lines = content.toString("utf8").replace(/\r\n?/g, "\n").split("\n");
    for (let index = 0; index < lines.length; index++) {
      expression.lastIndex = 0;
      if (!expression.test(lines[index])) continue;
      count++;
      const label = details.isDirectory() ? relative : api.basename(file);
      const first = Math.max(0, index - context), last = Math.min(lines.length - 1, index + context);
      for (let line = first; line <= last; line++) {
        output.push(`${label}${line === index ? ":" : "-"}${line + 1}${line === index ? ": " : "- "}${lines[line].slice(0, 4000)}`);
      }
      if (count >= limit) { limitReached = true; break; }
    }
    if (limitReached || Buffer.byteLength(output.join("\n"), "utf8") >= maximumTextBytes) break;
  }
  return { text: output.join("\n"), count, limitReached };
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => {
  let request;
  try { request = JSON.parse(line); }
  catch { process.stdout.write(JSON.stringify({ id: null, ok: false, error: { code: "EINVAL", message: "Invalid request" } }) + "\n"); return; }
  Promise.resolve().then(() => run(request)).then(value => {
    process.stdout.write(JSON.stringify({ id: request.id, ok: true, value }) + "\n");
  }, error => {
    process.stdout.write(JSON.stringify({ id: request.id, ok: false, error: { code: error?.code, message: error instanceof Error ? error.message : String(error) } }) + "\n");
  });
});
