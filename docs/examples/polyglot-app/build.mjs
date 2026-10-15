import { mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { build } from "esbuild";
const root = import.meta.dirname;
mkdirSync(join(root, "bin"), { recursive: true });
await build({ entryPoints: [join(root, "ui/client.mjs")], outfile: join(root, "ui/client.js"), bundle: true, format: "esm", platform: "browser", minify: true });
// Compiler is a developer dependency only; published binaries run without Go.
if (process.argv.includes("--native")) {
  const platform = process.env.GOOS ?? (process.platform === "win32" ? "windows" : process.platform);
  const arch = process.env.GOARCH ?? (process.arch === "x64" ? "amd64" : process.arch);
  const file = `worker-${platform === "windows" ? "win32" : platform}-${arch === "amd64" ? "x64" : arch}${platform === "windows" ? ".exe" : ""}`;
  const result = spawnSync(process.env.PINORY_GO ?? "go", ["build", "-trimpath", "-o", join(root, "bin", file), join(root, "worker.go")], { env: { ...process.env, CGO_ENABLED: "0" }, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("Go build failed");
}
