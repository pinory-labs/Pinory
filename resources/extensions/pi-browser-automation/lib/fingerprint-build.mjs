const version = "148.0.7778.215";

const builds = new Map([
  ["win32:x64", Object.freeze({
    platform: "win32",
    arch: "x64",
    version,
    archiveType: "zip",
    archiveExtension: "zip",
    url: `https://github.com/adryfish/fingerprint-chromium/releases/download/${version}/ungoogled-chromium_${version}-1.1_windows_x64.zip`,
    assetApiUrl: "https://api.github.com/repos/adryfish/fingerprint-chromium/releases/assets/453463736",
    sha256: "9ef3f471b7a6641b4224532522b29141ce3746e27d55788d88e2fd951f362579"
  })],
  ["linux:x64", Object.freeze({
    platform: "linux",
    arch: "x64",
    version,
    archiveType: "tar.xz",
    archiveExtension: "tar.xz",
    url: `https://github.com/adryfish/fingerprint-chromium/releases/download/${version}/ungoogled-chromium-${version}-1-x86_64_linux.tar.xz`,
    assetApiUrl: "https://api.github.com/repos/adryfish/fingerprint-chromium/releases/assets/453463088",
    sha256: "70d239830332e5820aa34dfcb284161cac0429eee25da642830afe04bda717f4"
  })]
]);

export function fingerprintBuild(platform = process.platform, arch = process.arch) {
  return builds.get(`${platform}:${arch}`) ?? null;
}

export function supportsFingerprintPlatform(platform = process.platform, arch = process.arch) {
  return Boolean(fingerprintBuild(platform, arch));
}

export const fingerprintVersion = version;
