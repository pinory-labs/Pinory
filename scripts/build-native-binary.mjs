import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const [platform = process.platform, arch = process.arch, outDir = "build", compiler = process.env.PINORY_GO ?? "go"] = process.argv.slice(2);
if (!["win32", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch))
  throw new Error("Select a Windows or macOS native transfer target");
const folder = resolve(outDir, "security", "native-binary", `${platform}-${arch}`);
mkdirSync(folder, { recursive: true });
const result = resolve(folder, platform === "win32" ? "transfer.exe" : "transfer");
const temporary = `${result}.${randomUUID()}.tmp`;
const cwd = fileURLToPath(new URL("../app/core/security/native-binary/", import.meta.url));
const env = { ...process.env, GOOS: platform === "win32" ? "windows" : "darwin", GOARCH: arch === "x64" ? "amd64" : "arm64", CGO_ENABLED: "0" };

function goText(args) {
  const info = spawnSync(compiler, args, { cwd, env, encoding: "utf8", windowsHide: true });
  if (info.error) throw info.error;
  if (info.status !== 0) throw new Error(info.stderr || `Could not run go ${args[0]}`);
  return info.stdout.trim();
}

try {
  const built = spawnSync(compiler, ["build", "-mod=readonly", "-trimpath", "-ldflags=-s -w", "-o", temporary, "."], {
    cwd, env, stdio: "inherit", windowsHide: true,
  });
  if (built.error) throw built.error;
  if (built.status !== 0) throw new Error(`Native binary adapter build failed: ${platform}-${arch}`);
  const libraries = [["Go", goText(["env", "GOROOT"])]];
  for (const name of ["golang.org/x/sys", ...(platform === "darwin" ? ["github.com/ebitengine/purego"] : [])]) {
    libraries.push([name, goText(["list", "-mod=readonly", "-m", "-f", "{{.Dir}}", name])]);
  }
  const notices = libraries.map(([name, path]) => `${name}\n\n${readFileSync(resolve(path, "LICENSE"), "utf8").trim()}\n`);
  writeFileSync(resolve(folder, "THIRD_PARTY_NOTICES.txt"), notices.join("\n"));
  renameSync(temporary, result);
} finally { rmSync(temporary, { force: true }); }
