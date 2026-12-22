# HTTP process app

**English** · [简体中文](README.zh-CN.md)

This example uses a Python standard-library HTTP backend, an optional compiled Go backend, the official app UI bridge and the host's generic MCP adapter. No custom Node business server is required.

## Run the Python version

1. In the downloaded example directory (the one containing `package.json`), run `npm ci` and `npm run build`. It builds `client.mjs` without a Pinory checkout.
2. Run `npm run stage` to create a clean `dist/` package containing only the app manifest, page, built client, Python backend, icon and language catalogs. Do not include `node_modules`, build tools or the Go source.
3. Put `dist/` inside the target project, then use [preview and install](../../extension-contract.md#build-install-and-verify) on that directory. The first business request uses Pinory's managed Python 3.12; the example needs only the standard library.

Enable the app and select **Calculate**. The page calls `business/calculate` directly over HTTP. The Agent's MCP `calculate` tool calls the same endpoint with schema-checked parameters. `/host` demonstrates how a business request uses its bound identity to query Host API. `/state`, `/stream` and `/crash` are diagnostic routes for reuse, streaming and recovery; omit those from production packages.

## Background callbacks

Enable background operation for `projectServices.refresh.api: "business"`. The host posts to `/background/register`, then `/background/run` when due. The sample writes `latest-run.json` to the assigned project data directory and returns a `nextRunAt` five minutes later. Forward `X-Pinory-Context` unchanged on related Host API calls. Turning off the background service cancels the schedule; it does not disable foreground calculation.

## Use a native binary

Build Go for the real target, for example `go build -o bin/backend-win32-x64.exe backend.go` for Windows x64. Run `npm run stage -- dist-native --native`; staging writes a separate `dist-native/`, switches the manifest to the platform-specific executable and copies `bin/` instead of `backend.py`. The process entry is:

```json
{ "entry": "./bin/backend-{platform}-{arch}{exe}" }
```

Replace `backend.py` with the `bin/` directory in the staged package, and remove the Python `command` and `environment` as shown above. Include binaries for each advertised target. Renaming a binary does not change its architecture or OS. End users do not need Go. Other languages can implement the same readiness and HTTP contract. See [backends](../../extension-backends.md).
