import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ContainerEngine } from "../../app/core/security/sandbox/container-engine.ts";
import { runContainerCommand } from "../../app/core/security/sandbox/container-command.ts";

export const testFileProtocols = ["webdav", "smb", "sftp"] as const;

export async function startFileProtocolServer(input: {
  engine: ContainerEngine; protocol: typeof testFileProtocols[number]; image: string; smbImage?: string;
  gateway: string; fixtureDir: string; exportDir: string; readOnly?: boolean;
}) {
  const { engine, protocol, gateway, image, fixtureDir, exportDir, readOnly } = input;
  const name = "pinory-file-test-" + randomUUID(), port = randomInt(32768, 61000);
  const password = randomUUID(), username = protocol === "smb" ? "WORKGROUP\\pinory" : "fixture";
  const mount = `type=bind,source=${exportDir},target=/export${readOnly ? ",readonly" : ""}`;
  const run = (args: string[], timeout = 10_000) => runContainerCommand(engine, args, timeout);
  const args = ["run", "--detach", "--name", name, "--network", "host", "--read-only", "--cap-drop=ALL",
    "--pids-limit", "32", "--memory", "128m", "--cpus", "1", "--tmpfs", "/tmp:rw,nosuid,nodev", "--mount", mount];
  let hostKey: string | undefined;
  if (protocol === "smb") {
    const config = join(fixtureDir, "smb.conf");
    await writeFile(config, ["[global]", "server role = standalone server", "security = user", "server min protocol = SMB2",
      "passdb backend = smbpasswd:/tmp/smb/passwd", "private dir = /tmp/smb/private", "lock directory = /tmp/smb/lock",
      "state directory = /tmp/smb/state", "cache directory = /tmp/smb/cache", "pid directory = /tmp/smb", "ncalrpc dir = /tmp/smb/ncalrpc",
      "log file = /tmp/smb/log", "load printers = no", "disable spoolss = yes", "smb ports = " + port,
      "interfaces = " + gateway, "bind interfaces only = yes", "[documents]", "path = /export",
      `read only = ${readOnly ? "yes" : "no"}`, "valid users = pinory", "follow symlinks = no", "wide links = no", ""].join("\n"));
    const script = (readOnly ? "" : 'find /export -type f -exec chown pinory {} + && ')
      + 'mkdir -p /tmp/smb/private /tmp/smb/lock /tmp/smb/state /tmp/smb/cache && '
      + 'printf "%s\\n%s\\n" "$PINORY_TEST_SMB_PASSWORD" "$PINORY_TEST_SMB_PASSWORD" | smbpasswd -c /fixture/smb.conf -s -a pinory && '
      + 'exec smbd --foreground --no-process-group --debug-stdout --configfile=/fixture/smb.conf';
    args.push("--user", "0:0", "--cap-add=SETUID", "--cap-add=SETGID", "--cap-add=DAC_OVERRIDE",
      ...(readOnly ? [] : ["--cap-add=CHOWN"]),
      "--mount", `type=bind,source=${config},target=/fixture/smb.conf,readonly`, "--env", "PINORY_TEST_SMB_PASSWORD=" + password,
      "--entrypoint", "/bin/sh", input.smbImage!, "-c", script);
  } else {
    args.push("--user", `${process.getuid!()}:${process.getgid!()}`);
    if (protocol === "sftp") {
      const key = join(fixtureDir, "host");
      execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
      hostKey = (await readFile(key + ".pub", "utf8")).trim();
      args.push("--mount", `type=bind,source=${key},target=/fixture/host,readonly`);
    }
    args.push("--env", "RCLONE_USER=" + username, "--env", "RCLONE_PASS=" + password,
      "--entrypoint", "/usr/bin/rclone", image, "serve", protocol, "/export", "--addr", `${gateway}:${port}`,
      "--config", "/dev/null", "--log-level", "ERROR", ...(readOnly ? ["--read-only"] : []),
      ...(hostKey ? ["--key", "/fixture/host"] : []));
  }
  const close = async () => {
    await run(["unpause", name], 5000);
    const removed = await run(["rm", "--force", name]);
    assert.equal(removed.code, 0, removed.stderr);
  };
  try {
    const started = await run(args);
    assert.equal(started.code, 0, started.stderr);
    const until = performance.now() + 10_000;
    for (;;) {
      const ready = await run(["exec", name, "bash", "-c", `exec 3<>/dev/tcp/${gateway}/${port}`], 2000);
      if (ready.code === 0) break;
      assert.ok(performance.now() < until, ready.stderr);
      await delay(100);
    }
    return { name, hostKey, username, password, close,
      url: `${protocol === "webdav" ? "http" : protocol}://${gateway}:${port}${protocol === "smb" ? "/documents/" : "/"}` };
  } catch (error) {
    const log = await run(["logs", "--tail", "30", name], 5000);
    await close().catch(() => {});
    throw new Error(`Failed to prepare ${protocol} fixture: ${log.stdout ?? ""}${log.stderr ?? ""}`, { cause: error });
  }
}
