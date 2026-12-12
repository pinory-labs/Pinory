# Offline dependencies for marketplace extensions

**English** · [简体中文](marketplace-offline-dependencies.zh-CN.md)

Apps, plugins and skills can declare four independent targets: **Windows**, **macOS**, **Linux** (all native), and **Isolated system**. A Windows disk utility can publish for Windows only. Checking native Linux does not imply isolation support, and checking isolation does not imply native Linux support. An extension that supports macOS and isolated Linux can select exactly those two. Use separate environment entries when CPU architectures or runtime requirements differ. Themes have their own packaging rules.

Selecting **Isolated system** means that the published package must carry the Linux dependencies for every architecture it claims to support. A dependency-free script or UI needs no empty bundle. The host verifies and prepares packaged dependencies on first use and reuses them afterward. If preparation fails, it does not silently contact public registries. This also applies to isolated systems hosted on Windows. Native installations retain their normal platform, lockfile and permission rules. Pinory manages interpreters; exclude credentials, database connections and business data from your package.

For a standalone Skill with a `pinory-package.json` manifest, the minimum Pinory and Host API versions apply whether you select the directory or `SKILL.md`. Incompatible Skills are excluded from discovery without deleting the files. Skills bundled with an app or plugin follow that package's contract.

## Listing screenshots

Screenshots are optional. Each listing can have up to six PNG, JPEG or WebP images, up to 2 MiB each. They belong to the listing, not to an individual release. Removing an image or replacing a logo removes the old reference immediately. Storage cleanup retries on failure. A live listing or a submission under review or awaiting publication keeps its images. After seven consecutive days without any of these uses, the store removes the images automatically. Keep the originals.

## Resubmitting a rejected package

A rejection closes that submission, not the version number. Correct the package and submit the same version again. Published versions remain reserved even after revocation. The store retains the review history and digest. Rejected archives expire after seven days unless an administrator places them on hold. Licensed versions register with the account service after approval and are published only once registration succeeds.

Browse older submissions and releases using the history pages. If an administrator cancels publication after approval but before distribution, the version stays reserved. Submit a new version instead.

## Build the package

- **Node:** Include `package.json` and an npm v2/v3 `package-lock.json` at the extension root. From the Pinory source tree run `node scripts/bundle-linux-dependencies.mjs "<extension-directory>" x64 arm64`, listing only the architectures you support. It verifies SHA-512 and writes all required archives, including transitive dependencies, to `vendor/npm/`. Shared archives are stored once. Do not copy the developer machine's `node_modules`. Use `PINORY_BUNDLE_NPM_REGISTRY` for an HTTPS mirror or `NPM_CONFIG_CACHE` to reuse npm's content cache. Prebuild dependencies that require local directories, Git or installation-time compilation. Publishing does not execute dependency installation scripts.
- **Python:** List per-target lockfiles under `environment.dependencies.lockFiles`. Pin each direct and transitive package with `name==version --hash=sha256:digest`. Put the complete wheel set under `vendor/linux-x64/`, `vendor/linux-arm64/` or the relevant target directory. For example, on the target Linux build environment run `python -m pip download --only-binary=:all: --require-hashes -r requirements.lock -d vendor/linux-x64`. Published locks must not contain URLs, nested requirements or additional indexes. The isolated installer uses the selected interpreter and runs `pip check`.
- **Native programs and other languages:** Ship the Linux executable and the libraries it needs. For instance, ship `dotnet publish` output rather than restoring NuGet packages on the user's first launch. Declare required framework versions in the [runtime environment](runtime-environments.md).

Select only architectures you have tested: leaving architecture unrestricted advertises all architectures. The marketplace checks manifests, locks and file digests; the host also checks the project environment before installation. Test by opening each entry in a **fresh target Linux project with external network disabled**. A static check cannot establish wheel ABI compatibility, the availability of shared libraries, or that a lazily imported module is present. Business functions that need a database or external service still require their own configuration and permissions.
