# Install and select resources

**English** · [简体中文](resources.zh-CN.md)

Pinory distinguishes skills, prompt templates, themes, apps and plugins. Bundled resources live under `resources/`; user overrides under `userdata/.pi/`; project resources under `<project>/.pi/`. A project-specific override applies to its project. The effective identity and allowed data scopes depend on the resource type and install location, not just its display name.

Skills supply task instructions and optional scripts. Prompt templates supply reusable text. Themes define presentation and interaction. Apps expose a workspace UI; plugins can provide tools, settings and background services. Enabling a plugin and starting a particular tool are separate. A directory on disk is not sufficient to make every service run.

Each workspace theme is a folder under the layer's `themes/` directory with its own HTML, CSS, JavaScript and optional translations. The choice of theme and its preferences may be shared. Changes to the layout are project-only. See [workspace themes](workspace-themes.md) for the SDK, sample ZIPs and recovery.

Import finished packages using the preview and installation flow. Check the package type, ID, install scope and declared entry points before enabling. Keep private mutable data and prepared dependencies out of the user's source documents. Browse [plugin management](plugin-management.md), [runtime environments](runtime-environments.md) and [capability loading](capability-loading.md) for the corresponding contracts.
