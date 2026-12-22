export type WorkspaceChanges = { before: number; paths: readonly string[] };

/** Trusted metadata probe of the task's private OverlayFS upper layer. */
export const overlayWorkChanges = String.raw`
import errno, json, os, re, stat, sys, time

def attribute(fd, name):
    try:
        return os.getxattr("/proc/self/fd/" + str(fd), "trusted.overlay." + name)
    except OSError as error:
        if error.errno != errno.ENODATA:
            raise
        return None

def changes(root):
    dirty = []
    visited = 0
    def walk(fd, path, depth):
        nonlocal visited
        # A replaced or redirected directory may map to different lower files.
        if depth > 20 or attribute(fd, "redirect") is not None or attribute(fd, "opaque") is not None:
            dirty.append(path)
            return
        directory = os.open(".", os.O_RDONLY | os.O_DIRECTORY, dir_fd=fd)
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    visited += 1
                    if visited > 4096:
                        raise ValueError("upper layer has too many entries")
                    # Non-UTF-8 names cannot identify a path in the worker's manifest.
                    entry.name.encode("utf-8", "strict")
                    name = path + "/" + entry.name if path else entry.name
                    child = os.open(entry.name, os.O_PATH | os.O_NOFOLLOW, dir_fd=directory)
                    try:
                        mode = os.fstat(child).st_mode
                        if stat.S_ISDIR(mode):
                            walk(child, name, depth + 1)
                        elif not stat.S_ISREG(mode) or attribute(child, "metacopy") is None or attribute(child, "redirect") is not None:
                            dirty.append(name)
                    finally:
                        os.close(child)
        finally:
            os.close(directory)
    fd = os.open("upper", os.O_PATH | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=root)
    try:
        walk(fd, "", 0)
    finally:
        os.close(fd)
    return dirty

def start_ticks(proc):
    with open(proc + "/stat", encoding="utf-8") as file:
        fields = file.read().rsplit(") ", 1)[1].split()
    return None if fields[0] == "Z" else fields[19]

def inspect(task, tree):
    if not re.fullmatch("[a-f0-9-]{36}", task) or not re.fullmatch("[a-z]+", tree):
        return None
    base = "/tmp/pinory-tasks/" + task
    with open(base + ".json", encoding="utf-8") as file:
        identity = json.load(file)
    pid = identity.get("pid")
    if type(pid) is not int or pid <= 0:
        return None
    proc = "/proc/" + str(pid)
    ticks = identity.get("childStart")
    if not ticks or start_ticks(proc) != ticks:
        return None
    root = os.open(proc + "/root", os.O_PATH | os.O_DIRECTORY)
    try:
        if start_ticks(proc) != ticks:
            return None
        overlay = os.open((base + ".overlay/" + tree).lstrip("/"), os.O_PATH | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=root)
        try:
            if not stat.S_ISREG(os.stat("active", dir_fd=overlay, follow_symlinks=False).st_mode):
                return None
            return changes(overlay)
        finally:
            os.close(overlay)
    finally:
        os.close(root)

try:
    before = time.time_ns() // 1000000
    paths = inspect(sys.argv[1], sys.argv[2])
    print(json.dumps(None if paths is None else {"before": before, "paths": paths}, ensure_ascii=False))
except (OSError, ValueError, IndexError):
    print("null")
`;

export const workspaceCheckpointMethod = "bot.checkpointFiles";

/** Only small host control frames are inspected. All other input, including
 * large attachments, streams through without being buffered or parsed. */
export function overlayCheckpointInput(task: string, python: string, script: string, method: string, trees: readonly string[],
  activation?: { task: string; load: (grant: { root: string; nodeUpdating: boolean; pythonUpdating: boolean }) => unknown }) {
  const { Transform } = require("node:stream") as typeof import("node:stream");
  const { execFile } = require("node:child_process") as typeof import("node:child_process");
  const limit = activation ? 512 : 128;
  let prefix = Buffer.alloc(0), passthrough = false;
  const probe = (tree: string) => new Promise<WorkspaceChanges | undefined>(resolve => {
    execFile(python, ["-I", "-c", script, task, tree], { timeout: 2500, maxBuffer: 512 * 1024 }, (error, stdout) => {
      if (error) return resolve(undefined);
      try { resolve(JSON.parse(stdout) as WorkspaceChanges | undefined ?? undefined); }
      catch { resolve(undefined); }
    });
  });
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const transform = this;
      void (async () => {
        for (let start = 0; start < chunk.length;) {
          const newline = chunk.indexOf(10, start), end = newline < 0 ? chunk.length : newline + 1;
          const part = chunk.subarray(start, end);
          start = end;
          if (passthrough || prefix.length + part.length > limit) {
            if (prefix.length) transform.push(prefix);
            prefix = Buffer.alloc(0);
            transform.push(part);
            passthrough = newline < 0;
            continue;
          }
          prefix = Buffer.concat([prefix, part]);
          if (newline < 0) continue;
          const line = prefix;
          prefix = Buffer.alloc(0);
          const text = line.toString("utf8");
          let request;
          if (text.includes(method) || activation && text.includes("botDependency")) {
            try { request = JSON.parse(text); }
            catch { /* The worker retains responsibility for its protocol. */ }
          }
          // The host issues this task-scoped response only after retaining the package.
          if (activation && request?.kind === "response" && request.value?.botDependency === activation.task) {
            try { request.value = activation.load(request.value); }
            catch (error) {
              process.stderr.write(String(error) + "\n");
              request = { kind: "response", id: request.id, error: { message: "Bot dependency unavailable" } };
            }
            transform.push(JSON.stringify(request) + "\n");
            continue;
          }
          const tree = request?.params?.tree;
          if (request?.kind !== "request" || request.method !== method || !trees.includes(tree) ||
            !Number.isSafeInteger(request.id) || request.id <= 0) { transform.push(line); continue; }
          const changes = await probe(tree);
          if (!changes) { transform.push(line); continue; }
          transform.push(JSON.stringify({ kind: "request", id: request.id, method,
            params: { tree, changes } }) + "\n");
        }
      })().then(() => done(), (error: Error) => done(error));
    },
    flush(done) {
      if (prefix.length) this.push(prefix);
      done();
    },
  });
}
