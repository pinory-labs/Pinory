# Use the Browser app

**English** · [简体中文](browser.zh-CN.md)

Open **Browser** from the app list. Enter a URL and press Enter to navigate. You can use it directly, watch a page an Agent is operating, switch tabs or close an individual tab. The Browser app owns the panel and its tools; a theme does not get access to the browser account or its credentials.

Select the intended account and connection before opening a site. An explicitly configured executable or CDP endpoint identifies a specific browser; a connection to an existing browser is different from launching a managed one. For a managed launch, Pinory looks for the configured browser, managed Chromium, or a supported installed browser before preparing a runtime as applicable. The required binary must work in the actual project environment.

## Use Obscura from the panel

In Browser settings, create a separate project account, choose **Obscura**, and save. Set a fixed seed (or leave it blank to generate one), a built-in browser profile, a time zone and a viewport. Pinory looks for a registered Obscura runtime or uses the executable path you specify. Enter an address to open the saved account in the panel. Exit an existing manual session first to change accounts. This does not change the account used by Agent workflows. Obscura runs headless; Chromium-specific GPU and Canvas switches do not apply.

Obscura 0.2.9 also exposes its native stealth switch (on by default), stealth transport platform, request User-Agent and geolocation. Transport platform applies to stealth-enabled builds; it is separate from the JavaScript browser profile. The profile is fixed by default; select rotation only to pick a new profile per browser context. Leave optional overrides blank for engine defaults. Latitude and longitude set the center of the reported location, not your device's exact position. Screen characteristics, CPU, memory and audio are seed-derived, not separate controls.

`DNS_ADDRESS_BLOCKED` means the browser received the navigation command but refused the address returned by DNS. Check the site's DNS **inside the browser's execution environment**. If a proxy's Fake-IP mode supplies a reserved address for a public site, configure real DNS answers for that site and verify navigation with a read-only page before resuming a workflow. Do not disable browser network protection or replay completed writes.

On Linux, managed Obscura loads fonts from `/usr/share/fonts` when present. If Chinese text appears as boxes in the panel, check for CJK fonts in that directory inside the browser's execution environment. The standard Pinory runner includes them. After adding fonts, start a new browser process; refreshing the page does not reload the fonts.

**Apply to account draft** copies the detected time zone and window size. For a Windows or macOS Chromium client, it also selects the closest available Obscura profile for that OS. If no profile matches, the current selection is kept. The seed and proxy do not change. Select **Save** to persist the draft.

A workflow that launches by account ID without specifying a browser uses that account's saved browser on its next fresh launch. A running session does not switch engines, and Chromium sign-in data is not migrated to Obscura. Use a separate account to try another browser without changing existing workflows.

## Third-party browser apps

The host owner can select a browser app under **Project settings → Applications → Project browser app**. Installing an app does not select it. The choice applies to this project, not Bots. Switching closes existing browser views and sessions and is refused while a project task is active. Choose **Pinory built-in browser** to restore the original service. Account profiles, cookies and pending runs are not migrated.

Declare `browserProvider: { "version": 1, "view": "main" }` in `app.json`, referring to a project-scoped view. With no `entry`, this replaces only the panel: use the [browser backend SDK](extension-api.md) from that view's authenticated App connection. Observation, tickets, control leases and revocation still belong to the host.

To implement tools as well, add `"entry": "./provider.mjs"`. Export `callBrowser({ body, context, signal })`. `body` contains `version`, the public tool `name`, `arguments` with a host-assigned `sessionOwner` and scoped session, and `workflowSource` when the host resolves a Skill workflow. Return an MCP tool result; report unsupported operations with `isError: true`. Scope sessions and runs to `sessionOwner`. An independent provider renders its own display; it cannot observe the built-in display or inherit its credential broker token. It receives the arguments of calls sent to it, so select only an app you trust.

Keep the bundled Browser package enabled to publish the existing Agent MCP tool names. Do not register them again or call `browser.call` recursively. Calls fail without fallback if a selected provider is missing, disabled or its binding has changed. V1 does not delegate shared runtime installation (`browser_install`, `fingerprint_install`) or `workflow_resume`. Try the [read-only example](examples/browser-provider/app.json) in a disposable project's `.pi/apps/example-browser-provider/`: select it, call `browser_environment`, and check that `provider` is `example-browser-provider`.

## Connect an external browser

The public entry point is `browser_connect(session, cdpUrl, confirm)`. This release supports CDP only. A compatible browser needs no brand registration or change to Pinory: start it separately and explicitly supply its loopback endpoint. Use an HTTP discovery URL for servers with directly accessible page targets, or the browser-level WebSocket URL for servers that manage targets on a shared connection. Do not pass a page or iframe WebSocket URL.

Keep `browser_launch` for workflows that need a saved account and its managed Profile. Installing or connecting an external browser does not redirect those workflows.

Start the browser in the same environment as the Browser Worker. For example, run `obscura serve --host 127.0.0.1 --port 9322` with Obscura 0.2.9. Call `browser_connect` with:

```json
{"session":"obscura-trial","cdpUrl":"ws://127.0.0.1:9322/devtools/browser","confirm":true}
```

Use `browser_open` and `browser_state` with that session as usual. `browser_stop` detaches without terminating the external process. For other CDP servers, use the browser-level `webSocketDebuggerUrl` they advertise at `/json/version`; the existing HTTP discovery option is unchanged. Connecting does not change the default browser or account.

## Idle timeout

An unused managed browser can exit after five minutes of inactivity. Actual use, such as navigation or input, resets the idle timer. Passive display refresh, a poll or a heartbeat does not keep it alive indefinitely. Closing a tab removes that tab; closing a panel and terminating the entire browser are different operations. When diagnosing resource use, inspect the owning account and managed process instead of killing an arbitrary system browser.

For automation, discover the app's declared MCP tools in the current project and use the actual tab/account identifiers. Browser permission does not grant credential use. Use [secret references](secrets.md) for sensitive input. In an isolated project a host desktop browser and a browser inside the container have different environments. See [MCP](mcp.md), [runtime environments](runtime-environments.md) and [process management](process-management.md).
