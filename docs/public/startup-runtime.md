# Start Pinory and recover a workspace

**English** · [简体中文](startup-runtime.zh-CN.md)

In a release installation, run `pinory start` and open `http://127.0.0.1:30143`. On Windows, double-clicking `Pinory.exe` also opens the browser. A Windows source checkout uses `start.cmd` and serves its development frontend on port `30142`. For another computer or phone, substitute the host's LAN address. Set up the owner and sign in. Remote first-time setup also requires the one-time code from the host. See the [installation guide](releasing.md).

Open **Settings → Account → About Pinory** to find the version number, author, contact email and official website. Include the version number when reporting an extension compatibility issue.

## Extension compatibility

On discovery, Pinory checks the declared minimum Core and Host API versions for Apps and plugins, plus every App view contract. An incompatible package stays installed but does not load. Extension settings show the mismatch. A compatible replacement restores the previous enable preference. The marketplace recommends the highest compatible stable release among up to 100 recent published versions. If a legacy App lacks view metadata, choose package preflight before installation. Device checks run when the view opens. Replacing an installation requires confirmation.

From a source checkout, run `node scripts/check-extension-upgrade.mjs target/pinory-compatibility.json userdata/.pi project/.pi` with the target release's profile and the actual installation roots. The read-only report checks App, plugin and skill distribution requirements, view declarations and [static MCP tool inputs](mcp.md) without executing code. A nonzero exit indicates an issue or invalid input. This is not a test of project permissions, native dependencies or devices.

## If startup fails

If the host is not listening, inspect `server-current.err.log` and `server-current.out.log` under `<PINORY_HOME>/logs/`. Check an occupied port before starting a second instance. If the sign-in page or workspace fails to load, retry at the same address. Slow loading, a network interruption or closing the tab does not reset the selected theme or personal layout.

After sign-in, Pinory switches to the default theme in place when it detects a fault in the selected theme, such as a missing or invalid theme asset. If the theme prevents access to settings, enter `/safe-mode` in the address bar. With a verified session, direct entry restores the default theme for the project specified by `projectId`, or the last project opened in this browser if omitted. It also clears this account's pinned sessions and shortcut bar preferences for that project in this browser. If asked to sign in first, or if you followed an external link, confirm the reset afterwards. The global theme, other projects, desktop icon positions, files, conversations and background work are preserved.

## Runtime and loading

The host and Agent use the managed Node runtime. Other languages are selected on demand under their declared versions; missing Python is prepared and verified rather than silently borrowing an arbitrary system interpreter. See [runtime environments](runtime-environments.md). The HTTP listener, authentication, project registry and static configuration are available before loading the Agent execution library. Browsing models and reading saved conversation history use only the modules they need. Enabled project services and interrupted dependency installs still recover in the background.

If a restart interrupts the page's entry script download, the browser reloads the original address once after it can reach the Pinory page again. If the download fails again, select **Retry**. A slow download also shows **Retry** after 15 seconds; you can keep waiting.

When opening or refreshing a project, the loading screen stays visible until the theme's first layout is in place or the host workbench takes over. It does not wait for old messages or the model list.

An open workspace stays on screen during a brief connection interruption. Pinory shows a reconnecting message and resumes chat updates when the connection returns. Sign in again if the host reports that your session has expired. Conversation history and the model list load in the background; a slow chat does not block the App launcher. A batch of model lookups shares one snapshot of the local catalog file. The next read uses the current settings and catalog, including changes to the connection or a refreshed catalog.

Use [Docker deployment](docker.md) for containers; keep user state and project files separate from replaceable program assets. For host access settings, the public format is:

```json
{
  "pinory": {
    "web": {
      "allowLocalHosts": true,
      "allowedHosts": [],
      "deniedHosts": []
    }
  }
}
```
