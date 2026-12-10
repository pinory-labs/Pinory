import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { link, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

type Slot = { value: string; revision: string };
const idPattern = /^[0-9a-f-]{36}$/i;

/** Only individual approved fields are sealed. This store never receives a vault key. */
export class SecretAutomationStore {
  private readonly directory: string;
  private readonly seal: (data: Buffer, open: boolean) => Promise<Buffer>;
  constructor(directory: string, seal: (data: Buffer, open: boolean) => Promise<Buffer>) {
    this.directory = directory;
    this.seal = seal;
  }

  async save(id: string, slot: Slot) {
    const file = this.file(id);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const data = Buffer.from(JSON.stringify({ id, ...slot }));
    const temporary = `${file}.${randomBytes(8).toString("hex")}`;
    try {
      const ciphertext = await this.seal(data, false);
      await writeFile(temporary, ciphertext, { mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } finally {
      data.fill(0);
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  async load(id: string): Promise<Slot | undefined> {
    const file = this.file(id);
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 512 * 1024) return;
      const data = await this.seal(await readFile(file), true);
      try {
        const entry = JSON.parse(data.toString());
        if (entry.id === id && typeof entry.value === "string" && typeof entry.revision === "string")
          return { value: entry.value, revision: entry.revision };
      } finally { data.fill(0); }
    } catch { /* Missing slot, changed machine identity, or damaged data: fail closed. */ }
  }

  async remove(id: string) { await rm(this.file(id), { force: true }); }

  private file(id: string) {
    if (!idPattern.test(id)) throw new Error("无效的凭据授权记录");
    return join(this.directory, id);
  }
}

export function hostSecretAutomation(directory: string) {
  const credentialFile = process.env.PINORY_SECRET_AUTOMATION_KEY_FILE;
  let load: (() => Promise<Buffer>) | undefined;
  if (credentialFile && isAbsolute(credentialFile)) {
    // A deployment-supplied key belongs to the service identity (e.g. a systemd
    // credential), never to projects, a worker mount or an environment value.
    load = async () => {
      const stat = await lstat(credentialFile);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 32 ||
        (process.platform !== "win32" && (stat.mode & 0o077) !== 0))
        throw new Error("凭据自动使用密钥未由部署服务安全提供");
      return readFile(credentialFile);
    };
  } else if (process.platform === "win32" && process.env.SystemRoot) {
    const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    load = async () => {
      const file = join(directory, "key.dpapi");
      try { return await windowsProtect(powershell, await readFile(file), true); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const candidate = randomBytes(32), temporary = `${file}.${randomBytes(8).toString("hex")}`;
      try {
        await writeFile(temporary, await windowsProtect(powershell, candidate, false), { flag: "wx", mode: 0o600 });
        await link(temporary, file);
        return Buffer.from(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        return await windowsProtect(powershell, await readFile(file), true);
      } finally {
        candidate.fill(0);
        await rm(temporary, { force: true }).catch(() => {});
      }
    };
  }
  if (!load) return;
  const loadKey = load;
  let key: Promise<Buffer> | undefined;
  const aad = Buffer.from("Pinory secret automation v1");
  return new SecretAutomationStore(directory, async (data, open) => {
    const bytes = await (key ??= loadKey().catch(error => { key = undefined; throw error; }));
    if (open) {
      if (data.length < 28) throw new Error("无法读取自动使用凭据");
      const decipher = createDecipheriv("aes-256-gcm", bytes, data.subarray(0, 12)).setAAD(aad);
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
    }
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", bytes, iv).setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  });
}

function windowsProtect(executable: string, data: Buffer, open: boolean): Promise<Buffer> {
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; ` +
    `$d=[System.Convert]::FromBase64String([Console]::In.ReadToEnd()); ` +
    `$r=[System.Security.Cryptography.ProtectedData]::${open ? "Unprotect" : "Protect"}` +
    `($d,[System.Text.Encoding]::UTF8.GetBytes('Pinory secret automation v1'),[System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
    `[Console]::Out.Write([System.Convert]::ToBase64String($r));`;
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      // This deadline includes a cold Windows PowerShell startup under the service identity.
      { windowsHide: true, timeout: 60_000, stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", chunk => chunks.push(chunk));
    const failed = () => reject(new Error("Windows 无法保护自动使用凭据"));
    child.on("error", failed);
    child.on("close", code => {
      if (code !== 0 || !chunks.length) failed();
      else resolve(Buffer.from(Buffer.concat(chunks).toString("ascii"), "base64"));
      for (const chunk of chunks) chunk.fill(0);
    });
    child.stdin.on("error", failed);
    child.stdin.end(data.toString("base64"));
  });
}
