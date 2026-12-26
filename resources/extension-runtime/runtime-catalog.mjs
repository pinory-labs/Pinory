import { inspectRuntimeInstallation, resolveRuntimeCandidates, versionMatches } from "./runtime-environment.mjs";
import { join } from "node:path";
import { executeProcess, installRuntimeDistribution, installSearchRuntime, resolveRuntimeDistributionVersion,
  resolveSearchRuntimeVersion } from "./runtime-manager.mjs";
import { resolveToolchain, resolveToolchainVersion, rustBuildTargetInstalled } from "./toolchain-manager.mjs";
import { browserComponents, browserDistribution, installBrowserDistribution } from "./browser-distributions.mjs";

const platforms = Object.freeze({
  node: ["win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"],
  python: ["win32-x64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"],
  toolchain: ["win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"],
});

export const runtimeComponents = Object.freeze([
  { id: "node", directory: "node", category: "runtime", description: "Node.js", origins: ["https://nodejs.org"], targets: platforms.node },
  { id: "python", directory: "python", category: "runtime", description: "Python",
    origins: ["https://api.github.com", "https://github.com", "https://release-assets.githubusercontent.com"], targets: platforms.python },
  { id: "go", directory: "go", category: "compiler", description: "Go", origins: ["https://go.dev", "https://dl.google.com"], targets: platforms.toolchain },
  { id: "rust", directory: "rust", category: "compiler", description: "Rust", origins: ["https://static.rust-lang.org"],
    targets: platforms.toolchain, nativeInstaller: true, buildTargets: Object.freeze(["wasm32-unknown-unknown"]) },
  { id: "dotnet", directory: "dotnet", category: "runtime", description: ".NET Runtime", origins: ["https://builds.dotnet.microsoft.com"], targets: platforms.toolchain },
  { id: "dotnet-aspnetcore", directory: "dotnet-aspnetcore", category: "runtime", description: "ASP.NET Core Runtime", origins: ["https://builds.dotnet.microsoft.com"], targets: platforms.toolchain },
  { id: "dotnet-sdk", directory: "dotnet-sdk", category: "compiler", description: ".NET SDK", origins: ["https://builds.dotnet.microsoft.com"], targets: platforms.toolchain },
  { id: "tools/rg", directory: "tools/rg", category: "tool", description: "ripgrep",
    origins: ["https://api.github.com", "https://github.com", "https://release-assets.githubusercontent.com"], targets: platforms.toolchain },
  { id: "tools/fd", directory: "tools/fd", category: "tool", description: "fd",
    origins: ["https://api.github.com", "https://github.com", "https://release-assets.githubusercontent.com"], targets: platforms.toolchain },
  ...browserComponents,
].map(item => Object.freeze({ ...item, origins: Object.freeze(item.origins), targets: Object.freeze(item.targets) })));

const byId = new Map(runtimeComponents.map(item => [item.id, item]));
const identity = (platform, arch) => `${platform}-${arch}`;

export function runtimeComponent(id) {
  return byId.get(id);
}

export function runtimeComponentSupports(id, platform, arch) {
  return byId.get(id)?.targets.includes(identity(platform, arch)) === true;
}

export function runtimeComponentCanInstall(id, platform, arch) {
  return runtimeComponentSupports(id, platform, arch) && (!byId.get(id).nativeInstaller
    || (platform === process.platform && arch === process.arch));
}

export function runtimeComponentBuildTarget(id, target) {
  if (target === undefined) return;
  if (!byId.get(id)?.buildTargets?.includes(target)) throw new Error(`Unsupported build target for runtime component ${id}`);
  return target;
}

export function runtimeComponentDirectory(id, version, platform, arch) {
  const component = byId.get(id);
  if (!component || !runtimeComponentSupports(id, platform, arch)) throw new Error(`Unsupported runtime component target: ${id}/${platform}-${arch}`);
  const resolved = component.category === "browser" ? /^\d+(?:\.\d+){2,3}$/ : /^\d+\.\d+\.\d+$/;
  if (typeof version !== "string" || !resolved.test(version)) throw new Error("Runtime installation requires a resolved version");
  return `${component.directory}/${version}/${identity(platform, arch)}`;
}

export function installedRuntimeComponent(id, runtime, platform, arch, requirement = "*", buildTarget) {
  const component = byId.get(id);
  if (!component || !runtimeComponentSupports(id, platform, arch)) return;
  const [candidate] = resolveRuntimeCandidates(runtime, component.directory, platform, arch, requirement);
  if (candidate && (!runtimeComponentBuildTarget(id, buildTarget) || rustBuildTargetInstalled(candidate.executable, buildTarget))) return candidate;
}

export async function resolveRuntimeComponentVersion({ id, requirement = "*", platform, arch, download = fetch }) {
  const component = byId.get(id);
  if (!component || !runtimeComponentSupports(id, platform, arch)) throw new Error(`Unsupported runtime component target: ${id}/${platform}-${arch}`);
  if (component.category === "browser") return (await browserDistribution(id, requirement, platform, arch, download)).version;
  versionMatches("0.0.0", requirement);
  if (id === "node" || id === "python")
    return resolveRuntimeDistributionVersion({ language: id, version: requirement, platform, arch, download });
  if (component.category === "compiler" || id.startsWith("dotnet"))
    return resolveToolchainVersion({ language: id, version: requirement, platform, arch, download });
  if (id === "tools/rg" || id === "tools/fd")
    return resolveSearchRuntimeVersion({ tool: id.slice("tools/".length), version: requirement, platform, arch, download });
  throw new Error(`No trusted installer is registered for ${id}`);
}

export async function installRuntimeComponent({ id, version, platform, arch, layout, env = process.env,
  run = executeProcess, download = fetch, onProgress, policy, buildTarget }) {
  const component = byId.get(id);
  if (!component || !runtimeComponentCanInstall(id, platform, arch)) throw new Error(`Unsupported runtime component installation: ${id}/${platform}-${arch}`);
  const target = runtimeComponentBuildTarget(id, buildTarget);
  runtimeComponentDirectory(id, version, platform, arch);
  if (component.category === "browser") {
    await installBrowserDistribution({ id, version, platform, arch, layout, env, run, download, onProgress });
  } else if (id === "node" || id === "python") {
    await installRuntimeDistribution({ language: id, version, platform, arch, layout, env, run, download, policy, onProgress });
  } else if (component.category === "compiler" || id.startsWith("dotnet")) {
    await resolveToolchain({ language: id, version, target, layout, env, run, allowInstall: true, targetPlatform: platform, targetArch: arch, download, policy, onProgress });
  } else if (id === "tools/rg" || id === "tools/fd") {
    await installSearchRuntime({ tool: id.slice("tools/".length), version, platform, arch, layout, env, run, download });
  } else {
    throw new Error(`No trusted installer is registered for ${id}`);
  }
  const installed = inspectRuntimeInstallation(join(layout.runtime, component.directory, version, identity(platform, arch)),
    id.split("/").at(-1), version, platform, arch);
  if (!installed) throw new Error(`Installed runtime component did not pass its Pinory manifest check: ${id}/${version}/${platform}-${arch}`);
  if (target && !rustBuildTargetInstalled(installed.executable, target)) throw new Error(`Rust build target is not installed: ${target}`);
  return installed;
}
