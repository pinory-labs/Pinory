import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { listRuntimeInstallations } from "../../../extension-runtime/runtime-environment.mjs";
import { fingerprintBuild } from "./fingerprint-build.mjs";

/** Bounded component lookup, never a disk scan or an automatic download. */
export function inspectFingerprintInstallation(roots, { platform = process.platform, arch = process.arch } = {}) {
  const build = fingerprintBuild(platform, arch);
  if (!build) return { available: false, status: "unsupported-platform", platform, arch };
  const checked = [];
  for (const root of roots) {
    const component = join(root, "browsers", "fingerprint-chromium");
    const installations = listRuntimeInstallations(root, "browsers/fingerprint-chromium", platform, arch);
    const installed = installations.find(item => item.version === build.version);
    if (installed) return { available: true, status: "ready", path: installed.executable, version: installed.version, requiredVersion: build.version, source: "runtime", layout: "versioned" };
    if (installations.length) checked.push({ path: component, status: "version-mismatch", versions: installations.slice(0, 5).map(item => item.version) });
    // Diagnose misplaced files without starting programs, copying them or
    // accepting an unregistered package as a managed runtime installation.
    const direct = join(component, platform === "win32" ? "chrome.exe" : "chrome");
    if (existsSync(direct)) checked.push({ path: direct, status: "unregistered-program" });
    const expected = join(component, build.version, `${platform}-${arch}`);
    if (existsSync(expected)) checked.push({ path: expected, status: "invalid-installation-metadata" });
    else if (existsSync(component)) {
      const entries = readdirSync(component, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^\d/.test(entry.name)).slice(0, 5).map(entry => entry.name);
      checked.push({ path: component, status: "no-matching-target", versions: entries });
    }
  }
  return { available: false, status: checked.length ? "unusable-installation" : "not-found", platform, arch, requiredVersion: build.version, checked };
}

export function browserInstallationError(discovery) {
  const detail = discovery.checked?.map(item => `${item.path} (${item.status}${item.version ? `: ${item.version}` : ""})`).join("; ");
  return Object.assign(new Error(detail
    ? `发现 fingerprint-chromium 目录，但当前 ${discovery.platform}-${discovery.arch} 无法使用：${detail}。先检查版本、可执行权限和 runtime 挂载；若是已验证的外部程序，可在账号的 browserPath 明确指定。标准安装应使用 <版本>/<系统>-<架构> 目录和 .pinory-runtime.json；不要直接重新下载。`
    : `当前执行环境未找到 fingerprint-chromium。先用 browser_environment 检查 runtime 可见性；若宿主已安装，请检查程序路径和挂载。确认缺少后，请让项目 Agent 通过 manage_runtime 申请 browsers/fingerprint-chromium。`),
  { code: "BROWSER_PROGRAM_UNAVAILABLE", browserDiscovery: discovery });
}
