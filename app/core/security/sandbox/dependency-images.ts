// The fixed container init is the only process allowed to mount an image.
// A task sends an identity, never a filename or a mount command. The FIFO,
// replies and per-extension parents are outside every business namespace.
export const dependencyBuildRoot = "/pinory/dependency-build";
export const imageInit = String.raw`
set -eu
base=/tmp/pinory-images
mkdir -p "$base/views" "$base/replies" "$base/users"
chmod 0733 "$base/replies"
mkfifo -m 622 "$base/control"
exec 8<>"$base/control"
mount --bind "$base/views" "$base/views"
mount --make-rshared "$base/views"
mountImage() {
  local file=$1 point=$2
  test -f "$file" && test ! -L "$file" && test "$(realpath -e -- "$file")" = "$file" || return 1
  # libfuse opens /dev/fuse and drops all capabilities before decoding data.
  mount.fuse3 "squashfuse_ll#$file" "$point" -o ro,allow_other,nosuid,nodev,drop_privileges 8>&- || return 1
  for ((n=0;n<100;n++)); do
    if mountpoint -q "$point" && stat -c %i "$point/." >/dev/null; then return 0; fi
    sleep .01
  done
  return 1
}
serve() {
  local parent="$base/views/$key" refs="$base/users/$key" image="$project/.pi/dependencies/$key/linux.squashfs"
  local point="$parent/$key"
  if [[ $op = close ]]; then
    rm -f -- "$refs/$task" || return 1
    if [[ -d $refs ]] && ! rmdir "$refs" 2>/dev/null; then
      # A different task still owns the mount. A retry after unmount failure
      # must also work once the empty reference directory is gone.
      compgen -G "$refs/*" >/dev/null && return 0
      return 1
    fi
    if mountpoint -q "$point"; then umount -l "$point" || return 1; fi
    if [[ -d $point ]]; then rmdir "$point" || return 1; fi
    if [[ -d $parent ]]; then rmdir "$parent" || return 1; fi
    return 0
  fi
  mkdir -p "$refs" "$point" || return 1
  touch "$refs/$task" || return 1
  if [[ $op = refresh ]] && mountpoint -q "$point"; then umount -l "$point" || return 1; fi
  if ! mountpoint -q "$point" && [[ -e $image || -L $image ]]; then mountImage "$image" "$point" || return 1; fi
}
trap 'exit 0' TERM INT
touch "$ready"
while read -r op key task nonce <&8; do
  [[ $key =~ ^[a-f0-9]{32}$ && $task =~ ^[a-f0-9-]{36}$ && $nonce =~ ^[a-f0-9-]{36}$ && $op =~ ^(open|refresh|close)$ ]] || continue
  if serve; then result=ok; else result=failed; fi
  touch "$base/replies/$nonce.$result"
done
`;

export function imageRequest(fs: typeof import("node:fs"), task: string, op: string, key: string) {
  const base = "/tmp/pinory-images";
  const wait = new Int32Array(new SharedArrayBuffer(4));
  // Replies belong to init. Use a unique request id for each transaction.
  const fd = fs.openSync(base + "/control", fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
  const nonce = globalThis.crypto.randomUUID();
  const reply = base + "/replies/" + nonce;
  try { fs.writeSync(fd, op + " " + key + " " + task + " " + nonce + "\n"); } finally { fs.closeSync(fd); }
  const end = Date.now() + 10000;
  while (!fs.existsSync(reply + ".ok")) {
    if (fs.existsSync(reply + ".failed")) {
      fs.unlinkSync(reply + ".failed");
      throw new Error("Cannot " + op + " dependency image: " + key);
    }
    if (Date.now() >= end) throw new Error("Dependency image service timed out");
    Atomics.wait(wait, 0, 0, 5);
  }
  fs.unlinkSync(reply + ".ok");
}

/** A Supervisor can die between any two operations. Persist intent in the
 * private tmpfs before opening an image; both exit paths use this release. */
export function releaseTaskViews(fs: typeof import("node:fs"), cp: typeof import("node:child_process"), task: string,
  journal: string, request: typeof imageRequest) {
  if (!/^[a-f0-9-]{36}$/.test(task)) throw new Error("Invalid task identity");
  // Keep the journal until every step succeeds. Close is idempotent, so
  // cleanup after an interrupted Supervisor can replay the entire journal.
  const failures: unknown[] = [];
  const attempt = (action: () => void) => {
    try { action(); } catch (error) { failures.push(error); }
  };
  const view = "/tmp/pinory-bot-views/" + task;
  if (fs.existsSync(view)) attempt(() => {
    const targets = fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n").map(line => line.split(" ")[4])
      .filter((p): p is string => !!p && p.startsWith(view + "/")).sort((a, b) => b.length - a.length);
    for (const target of targets) attempt(() => { cp.execFileSync("/bin/umount", ["-l", "--", target]); });
    if (!failures.length) fs.rmSync(view, { recursive: true, force: true });
  });
  const recorded = fs.existsSync(journal);
  if (recorded) {
    for (const record of fs.readFileSync(journal, "utf8").split("\n")) {
      if (!record) continue;
      if (!/^[wr][a-f0-9]{32}$/.test(record)) {
        failures.push(new Error("Invalid dependency record"));
        continue;
      }
      const key = record.slice(1);
      if (record[0] === "w") {
        attempt(() => {
          const slot = "/workspace/.pi/dependencies/" + key;
          if (fs.existsSync(slot) && fs.realpathSync(slot) === slot)
            fs.rmSync(slot + "/linux.squashfs." + task + ".partial", { force: true });
        });
        attempt(() => fs.rmSync("/pinory/dependency-build/" + task, { recursive: true, force: true }));
      }
      attempt(() => request(fs, task, "close", key));
    }
  }
  if (failures.length) throw new AggregateError(failures, "Task view cleanup failed: " + failures.join("; "));
  if (recorded) fs.unlinkSync(journal);
}

/** Executed by the trusted Supervisor, before bwrap and after its exit. */
export function dependencyImages(fs: typeof import("node:fs"), cp: typeof import("node:child_process"), task: string,
  mounts: Array<{ source: string; access: string; target: string }>, detached: boolean, journal: string, request: typeof imageRequest) {
  const base = "/tmp/pinory-images";
  const scratch = "/pinory/dependency-build/" + task;
  const project = detached ? "/pinory/bot-source-project" : "/workspace";
  const opened = new Set<string>();
  let writer: string | undefined;
  let live: string | undefined;
  return {
    prepare(selected = mounts) {
      for (const mount of selected) {
        const match = /^\/pinory\/(extension-data|bot-source-dependencies)\/([a-f0-9]{32})\/dependencies(\/.*)?$/.exec(mount.source);
        if (!match) continue;
        const key = match[2]!, tail = match[3] ?? "";
        if (detached !== (match[1] === "bot-source-dependencies") || tail.split("/").some(p => p === "." || p === ".."))
          throw new Error("Invalid dependency image");
        if (!opened.has(key)) {
          const writing = selected.some(item => item.access === "write" && item.source === "/pinory/extension-data/" + key + "/dependencies");
          fs.appendFileSync(journal, (writing ? "w" : "r") + key + "\n", { mode: 0o600 });
          opened.add(key);
          request(fs, task, "open", key);
        }
        const parent = base + "/views/" + key;
        const source = parent + "/" + key;
        if (mount.access === "write") {
          if (detached || tail || writer || mount.target !== "/pinory/dependencies/" + key) throw new Error("Invalid image writer");
          writer = key;
          fs.mkdirSync(scratch, { mode: 0o700 });
          fs.mkdirSync(scratch + "/tree", { mode: 0o755 });
          // Copy only on mutation. Preserve symlinks and the venv's final absolute paths.
          if (fs.readdirSync(source).length) cp.execFileSync("/bin/cp", ["-a", "--no-preserve=ownership", source + "/.", scratch + "/tree"]);
          mount.source = scratch + "/tree";
        } else {
          mount.source = source + tail;
          if (tail && fs.existsSync(mount.source) && fs.realpathSync(mount.source) !== mount.source) throw new Error("Invalid dependency image path");
          if (!detached && !tail && mount.target === "/pinory/dependencies/" + key) live = parent;
        }
      }
    },
    liveParent() { return live; },
    commit() {
      if (!writer) return;
      const slot = project + "/.pi/dependencies/" + writer;
      if (fs.realpathSync(slot) !== slot || !fs.lstatSync(slot).isDirectory()) throw new Error("Invalid dependency image directory");
      const file = slot + "/linux.squashfs";
      const partial = file + "." + task + ".partial";
      const built = scratch + "/linux.squashfs";
      cp.execFileSync("/usr/bin/mksquashfs", [scratch + "/tree", built, "-noappend", "-no-xattrs", "-no-progress", "-quiet",
        "-exit-on-error", "-processors", "2", "-mem", "32M", "-comp", "gzip", "-Xcompression-level", "3"], { stdio: ["ignore", "ignore", "pipe"] });
      // DrvFS accepts bytes but can reject copyfile's chmod/fchown step.
      const output = fs.openSync(partial, "wx");
      try {
        cp.execFileSync("/bin/cat", [built], { stdio: ["ignore", output, "pipe"] });
        fs.fsyncSync(output);
      } finally { fs.closeSync(output); }
      fs.renameSync(partial, file);
      request(fs, task, "refresh", writer);
    }
  };
}
