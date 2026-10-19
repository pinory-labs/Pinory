import { resolveLanguageRuntime, executeProcess } from "../resources/extension-runtime/runtime-manager.mjs";

const download = url => fetch(url, { signal: AbortSignal.timeout(600000) });
const python = await resolveLanguageRuntime({ language: "python", version: "3.12", layout: { runtime: "/tmp/pinory-build-runtime" }, download });
const result = await executeProcess(python.executable, ["-m", "pip", "install", "--no-cache-dir", "--timeout", "30", "--retries", "3",
  "--index-url", process.env.PIP_INDEX_URL || "https://pypi.tuna.tsinghua.edu.cn/simple",
  "--target", "/tmp/pinory-plugin-vendor/Lib/site-packages", "mempalace==3.4.0"], { timeoutMs: 600000 });
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
if (result.code !== 0) process.exit(1);
const check = await executeProcess(python.executable, ["-c", "import sys; sys.path.insert(0, '/tmp/pinory-plugin-vendor/Lib/site-packages'); import mempalace, chromadb"], { timeoutMs: 60000 });
if (check.code !== 0) throw new Error("Plugin dependencies failed Python 3.12 import verification: " + check.stderr);
