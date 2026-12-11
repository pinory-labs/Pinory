// The host and Browser App must agree on the supported build.
const version = "150.0.7871.186";

const builds = new Map([
  ["win32:x64", Object.freeze({
    platform: "win32",
    arch: "x64",
    version,
    archiveType: "zip",
    archiveExtension: "zip",
    url: `https://github.com/adryfish/fingerprint-chromium/releases/download/${version}/ungoogled-chromium_${version}-1.1_windows_x64.zip`,
    assetApiUrl: "https://api.github.com/repos/adryfish/fingerprint-chromium/releases/assets/605724683",
    sha256: "4d549c326e51ebbabf562fd365eb5380d9d4a81200da2c60f075c688d9a77e03"
  })],
  ["linux:x64", Object.freeze({
    platform: "linux",
    arch: "x64",
    version,
    archiveType: "tar.xz",
    archiveExtension: "tar.xz",
    url: `https://github.com/adryfish/fingerprint-chromium/releases/download/${version}/ungoogled-chromium-${version}-1-x86_64_linux.tar.xz`,
    assetApiUrl: "https://api.github.com/repos/adryfish/fingerprint-chromium/releases/assets/605720178",
    sha256: "48eff860053efd9ad498d51370f0a1f59f983df39c02a72ad2a8682cdead4055"
  })]
]);

export function fingerprintBuild(platform = process.platform, arch = process.arch) {
  return builds.get(`${platform}:${arch}`) ?? null;
}

export function supportsFingerprintPlatform(platform = process.platform, arch = process.arch) {
  return Boolean(fingerprintBuild(platform, arch));
}

export const fingerprintVersion = version;
