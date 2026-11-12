// Pinory Browser Display runtime: isolated Linux X11/RFB desktop lifecycle.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { userInfo } from "node:os";
import { connect } from "node:net";
import { paths } from "./paths.mjs";
import { spawnWithinRunner, terminateWithinRunner } from "./runner-boundary.mjs";
import { acquireDirectoryLock } from "./file-lock.mjs";
import { readManualControlLease } from "./manual-control.mjs";
import { RfbClientFilter } from "./rfb-input-filter.mjs";

const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "display", "launcher.sh");
const desktops = new Map(), streams = new Map();
let onHumanInput = () => {};
export function setDisplayActivityListener(listener) { onHumanInput = listener; }
export function displaySupport() {
  const commands = ["Xvnc", "xauth", "xdpyinfo", "dbus-run-session", "xfsettingsd", "xfwm4", "xfdesktop", "xfce4-panel"];
  const missing = commands.filter(c => !["/usr/bin", "/bin", "/usr/local/bin"].some(dir => existsSync(join(dir, c))));
  if (process.platform === "linux") { try { userInfo(); } catch { missing.push("运行用户的 passwd 条目（镜像需登记当前 UID，DBus 不能使用未知用户）"); } }
  return { supported: process.platform === "linux", ready: process.platform === "linux" && !missing.length, missing,
    install: "sudo apt-get install --no-install-recommends tigervnc-standalone-server tigervnc-common xfwm4 xfce4-settings xfdesktop4 xfce4-panel dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk" };
}
export async function startDisplay(session, viewport) {
  const support = displaySupport();
  if (!support.ready) throw new Error(`Linux 可见浏览器缺少环境：${support.missing.join(", ")}。${support.install}`);
  const previous = desktops.get(session);
  if (previous?.stopping) { await previous.stopping; return startDisplay(session, viewport); }
  if (previous) return previous;
  const key = createHash("sha256").update(`${paths.projectRoot}\0${session}`).digest("hex").slice(0, 16);
  const directory = `/tmp/pinory-display-${process.getuid()}-${key}`;
  mkdirSync(directory, { recursive: true, mode: 0o700 }); chmodSync(directory, 0o700);
  let lock, number;
  for (number = 20; number < 200; number++) {
    if (existsSync(`/tmp/.X${number}-lock`)) continue;
    try { lock = acquireDirectoryLock(`/tmp/pinory-xdisplay-${number}.lock`, { label: "Pinory display", timeoutMs: 1 }); break; } catch { /* Another runtime owns it. */ }
  }
  if (!lock) throw new Error("无法分配独立浏览器显示环境");
  const socket = join(directory, "rfb.sock"), envFile = join(directory, "environment");
  rmSync(envFile, { force: true });
  const child = spawnWithinRunner("bash", [launcher], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env,
    PINORY_BROWSER_DISPLAY_PROFILE: session, PINORY_BROWSER_DISPLAY_DISPLAY_NUM: String(number), PINORY_BROWSER_DISPLAY_SOCKET: socket,
    PINORY_BROWSER_DISPLAY_XAUTH: join(directory, "Xauthority"), PINORY_BROWSER_DISPLAY_ENV_FILE: envFile,
    PINORY_BROWSER_DISPLAY_CONFIG_HOME: join(paths.dataRoot, "display", key),
    PINORY_BROWSER_DISPLAY_GEOMETRY: `${viewport?.width ?? 1440}x${viewport?.height ?? 900}` } });
  let stderr = ""; child.stderr.on("data", b => { stderr = (stderr + String(b)).slice(-3000); });
  const desktop = { child, socket, directory, lock, env: null, backend: "rfb" };
  desktops.set(session, desktop);
  child.once("exit", () => {
    try { releaseDesktop(session, desktop); }
    catch (error) { console.error("Pinory browser desktop cleanup failed:", String(error)); }
  });
  try {
    const deadline = Date.now() + 20000;
    while (!existsSync(envFile) || !existsSync(socket)) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`虚拟桌面启动失败：${stderr}`);
      await new Promise(r => setTimeout(r, 100));
    }
    const env = {};
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const match = line.match(/^(?:export )?(DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS)=(.*)$/);
      if (match) env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
    }
    if (!env.DISPLAY || !env.XAUTHORITY) throw new Error("虚拟桌面没有发布 DISPLAY/XAUTHORITY");
    desktop.env = env; return desktop;
  } catch (error) { await stopDisplay(session); throw error; }
}
export async function stopDisplay(session) {
  sharedDisplays.delete(session);
  for (const [id, stream] of streams) if (stream.session === session) closeDisplayStream(id);
  const desktop = desktops.get(session); if (!desktop) return;
  return desktop.stopping ??= (async () => {
    await terminateWithinRunner(desktop.child);
    releaseDesktop(session, desktop);
  })();
}
function releaseDesktop(session, desktop) {
  if (desktop.cleaned) return;
  for (const [id, stream] of streams) if (stream.session === session) closeDisplayStream(id);
  desktop.lock.release();
  // This directory contains only this desktop's temporary socket, Xauthority
  // and published environment. Persistent display preferences live in dataRoot.
  rmSync(desktop.directory, { recursive: true, force: true });
  desktop.cleaned = true;
  if (desktops.get(session) === desktop) desktops.delete(session);
}
export async function openDisplayStream({ id, session, viewer }, send) {
  if (sharedDisplays.has(session)) throw new Error("并发会话使用各自页面的截图显示");
  if (streams.size >= 32 || streams.has(id)) throw new Error("观看连接数量超过限制");
  const desktop = desktops.get(session); if (!desktop) throw new Error("此会话使用截图兼容方式");
  const socket = connect(desktop.socket);
  const owner = `panel-${createHash("sha256").update(`${paths.projectRoot}\0${viewer}`).digest("hex").slice(0, 32)}`;
  const filter = new RfbClientFilter(() => readManualControlLease(session)?.owner === owner, () => onHumanInput(session));
  const stream = { socket, filter, session, viewer, send }; streams.set(id, stream);
  socket.on("data", data => {
    // Bounded chunks keep the authenticated stdin/stdout tunnel below its framing limit.
    for (let offset = 0; offset < data.length; offset += 65536) send({ id, data: data.subarray(offset, offset + 65536).toString("base64") });
  });
  socket.once("close", () => { streams.delete(id); send({ id, closed: true }); });
  await new Promise((res, rej) => { socket.once("connect", res); socket.once("error", rej); });
}
export function displayInput(id, data) {
  const stream = streams.get(id); if (!stream) return;
  try { const allowed = stream.filter.feed(Buffer.from(data, "base64")); if (allowed.length) stream.socket.write(allowed); }
  catch { closeDisplayStream(id); }
}
export function closeDisplayStream(id) { const stream = streams.get(id); streams.delete(id); stream?.socket.destroy(); }
const sharedDisplays = new Set();
export function suspendSharedDisplay(session) {
  sharedDisplays.add(session);
  for (const [id, stream] of streams) if (stream.session === session) closeDisplayStream(id);
}
export function displayMetadata(session) { return desktops.has(session) && !sharedDisplays.has(session) ? { backend: "rfb" } : { backend: "cdp" }; }
