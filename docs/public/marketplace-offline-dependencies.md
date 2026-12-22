# Publishing extensions and preparing offline packages

**English** · [简体中文](marketplace-offline-dependencies.zh-CN.md)

Apps, plugins and skills can declare four independent targets: **Windows**, **macOS (Apple Silicon only)**, **Linux** (all native), and **Isolated system**. A Windows disk utility can publish for Windows only. Checking native Linux does not imply isolation support, and checking isolation does not imply native Linux support. An extension that supports macOS and isolated Linux can select exactly those two. On macOS, omitting the architecture still means arm64. For Windows x64 and macOS arm64, declare separate environments. Use separate environment entries when CPU architectures or runtime requirements differ. Themes have their own packaging rules.

**Agents: prepare a light package for the marketplace unless the user explicitly asks otherwise.** Include the working app, built UI, assets, notices and required locks. Omit only archives that Pinory can fetch and verify from the locks. Keep essential files that cannot be restored. Do not include a development environment, caches, credentials or business data. Preparing or testing a package does not authorize submission.

The Extension Store defaults to a light package. Select **Include local dependency archives** to ship the archives on disk. Check the size and missing dependencies for each target before submitting.

Both native and isolated projects accept light packages. Pinory reuses ready project dependencies, verifies any included archives and downloads only missing files when authorized. An isolated project on Windows uses Linux dependencies. No third-party dependencies means no empty lock or archive is needed. A bundled package is also accepted under the same upload limit.

Native and isolated Linux use the same lock for the same CPU and runtime. A Linux target defaults to both modes. Restrict the mode if the extension needs access to host devices or files unavailable in isolation.

A supported Python runtime does not need to be installed before an online installation. Pinory reuses a compatible shared runtime or, with permission, prepares it on demand. If shared installation is unavailable, Pinory can prepare Python in the extension’s dependency directory. Browsing the store does not start a download.

For offline delivery, confirm the target OS, CPU and runtime, collect all direct and transitive archives for that target, and preinstall the runtime separately. Use a fresh project with the network disabled to verify the local import, launch and an actual operation. Report the target tested. An existing install or a bundle for another target is not proof of offline readiness.

For a standalone Skill with a `pinory-package.json` manifest, the minimum Pinory and Host API versions apply whether you select the directory or `SKILL.md`. Incompatible Skills are excluded from discovery without deleting the files. Skills bundled with an app or plugin follow that package's contract.

## Using the store in chat

With the Extension Store enabled, ask your Agent to “check my app for publication without uploading it” or “check the review status of version 1.2.0”. The store window can stay closed. Search for `publish` or the local tool names below with `pinory_search_tools`, then pass the full name and arguments to `pinory_call_tool`.

1. Use `store.sources` to identify the account and store. Use `store.search` and `store.detail` to check available versions and compatibility. `store.install` takes the exact package and release IDs. Only request `overwrite` when the user wants to replace an installation.
2. To update an existing product, call `store.update_preview` with just `extensionId`. It checks your listing and previews a light package with automatic targets. It cannot create a product. For a new product, custom targets, or an ambiguous selection, use `store.publish_preview`. Existing products retain their listing and license even if `listing` is supplied. Use the returned `workspaceThemeKey` only to select a workspace theme. Omit it for other extensions. It selects a single publishing account, checks your listings and review history, then validates the ZIP. Resolve ambiguous stores or installations using the returned choices. Only new products need `listing` with the licensing mode and optional original language and description. Apps and plugins use the manifest version.
3. Prefer a light package. Check the review notes, package origin and targets. Without `requirements`, a previous package contract takes priority. Otherwise Pinory suggests the OS and CPU combinations covered by all declared lock files for managed runtimes. A `default` lock alone does not imply platform support. Without target-specific locks, the Agent uses the current project. Review the suggested modes and narrow them if needed. An explicit environment without architectures covers every architecture. Only `ready: true` is a submission plan. After the user approves submission and confirms distribution rights, call `store.publish` with only `planId` and `redistributionConfirmed: true`. A plan expires after ten minutes or one use. Prepare a new plan after changes.
4. `review` means pending review. Check `store.releases` with the package ID and version for the outcome or rejection notes. After an interrupted submission, look up the listing and status before retrying.

## Upload size and status

The default ZIP limit for apps, plugins and skills is 256 MiB. An individual store or its proxy may set a lower limit. Pinory checks the compressed ZIP against the limit reported by the store. The file preview shows the size before compression. Ship ready-to-run files. Build the frontend if it needs a build step. Interpreted scripts can ship as source.

**Uploading or validating** means the release has not reached the review queue. If the connection drops, refresh the release status. Retry the same version when it returns to **Draft**. **Pending review** confirms that the store accepted the submission.

## Listing screenshots

Screenshots are optional. Each listing can have up to six PNG, JPEG or WebP images, up to 2 MiB each. They belong to the listing, not to an individual release. Removing an image or replacing a logo removes the old reference immediately. Storage cleanup retries on failure. A live listing or a submission under review or awaiting publication keeps its images. After seven consecutive days without any of these uses, the store removes the images automatically. Keep the originals.

## Resubmitting a rejected package

A rejection closes that submission, not the version number. Correct the package and submit the same version again. Published versions remain reserved even after revocation. The store retains the review history and digest. Rejected archives expire after seven days or on the next publication, whichever comes first, unless an administrator places them on hold. Licensed versions register with the account service after approval and are published only once registration succeeds.

The store distributes one release per product. Use a version higher than the last published one. Pending review, rejection and pending registration leave the current download available. Publication retires old links and queues unreferenced archives for deletion. Revoking the new release never restores an older one. Installed copies are not removed.

Updates inherit the current license mode. To change it, choose **My releases → More options → License for this update** before submitting. Licensed downloads require an entitlement covering the new version. Configure paid offers separately in the account system. Switching to free preserves existing orders and licenses and does not issue refunds.

Browse older submissions and releases using the history pages. If an administrator cancels publication after approval but before distribution, the version stays reserved. Submit a new version instead.

## Build the package

| Content | What to deliver |
| --- | --- |
| Build inputs | Keep development tools and caches on the build machine. |
| Finished extension | Always include entries, built UI (including bundled libraries), assets, licenses and non-restorable program files. |
| Shared runtime | Declare the interpreter or framework. For offline use, install it separately on the target. |
| Project dependencies | Keep production locks. Bundle verified archives for offline delivery. Pinory installs libraries in the project, not in the extension directory. |
| Business data | Keep documents, credentials and per-user settings outside the package. |

From a finished directory, call `manage_resource` with `{"action":"export","kind":"app","sourcePath":"build/notes","destination":"delivery/notes","target":"linux-x64"}`. This makes a **light** copy by default. Only when explicitly requested, add `"contents":"bundled"` to include the target's verified archives and fetch missing ones while online. `target` defaults to the project's runner. Keep the original directory intact. Use `installedPath` instead of `sourcePath` only to extract an editable copy; it is not a release build.

The publisher keeps archives present in the installed copy. For a local offline install, put the delivery directory in the target project and call `manage_resource` with `{"action":"preview","kind":"app","sourcePath":"delivery/notes","offline":true}`. Resolve `offline.missing` and `offline.missingRuntimes`, then change `action` to `install`, keeping `offline: true`. Use `plugin` or `skill` for those types. Services in one extension share one production lock and compatible runtime per language and target. Archive coverage does not prove the app runs; open the installed entry and exercise its services before publishing.

- **Node:** Include `package.json` and an npm v2/v3 `package-lock.json` at the extension root for production dependencies. For offline use put each target's production archives in `vendor/npm/<lowercase SHA-512 hex>.tgz`, using the lock's integrity digest. Include transitive and applicable optional dependencies. Do not copy `node_modules`. Prebuild dependencies that require local directories, Git or installation scripts.
- **Python:** List per-target lockfiles under `environment.dependencies.lockFiles`. Pin each direct and transitive package with `name==version --hash=sha256:digest`. For offline use collect wheels for the selected interpreter and platform. On Linux x64, for example, run `python -m pip download --only-binary=:all: --require-hashes -r requirements.lock -d vendor/linux-x64`. Published locks must not contain URLs, nested requirements or additional indexes. The installer runs `pip check`.
- **Native programs and other languages:** Ship the Linux executable and the libraries it needs. For instance, ship `dotnet publish` output rather than restoring NuGet packages on the user's first launch. Declare required framework versions in the [runtime environment](runtime-environments.md).

Select only architectures you have tested: leaving architecture unrestricted advertises all architectures. The marketplace checks manifests, locks and file digests; the host also checks the project environment before installation. Test each entry and declared service in a fresh target project. For offline delivery disable external networking during installation and testing. A static check cannot establish wheel ABI compatibility, the availability of shared libraries, or that a lazily imported module is present. Business functions that need a database or external service still require their own configuration and permissions.
