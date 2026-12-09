# HTTP process app

**English** · [简体中文](README.zh-CN.md)

This example uses a Python standard-library HTTP backend, an optional compiled Go backend, the official app UI bridge and the host's generic MCP adapter. No custom Node business server is required.

## Run the Python version

From the Pinory repository run `node docs/public/examples/http-process-app/build.mjs`. Install `app.json`, `ui.html`, the generated `client.mjs` and `backend.py` under the project's `.pi/apps/http-process-example/`, or package them with `node scripts/package-app.mjs docs/public/examples/http-process-app <new-output-directory> --skip-ui-build`. The release cannot rely on imports into the Pinory checkout. The build tool is not a runtime dependency.

Enable the app and select **Calculate**. The page calls `business/calculate` directly over HTTP. The Agent's MCP `calculate` tool calls the same endpoint with schema-checked parameters. `/host` demonstrates how a business request uses its bound identity to query Host API. `/state`, `/stream` and `/crash` are diagnostic routes for reuse, streaming and recovery; omit those from production packages.

## Background callbacks

Enable background operation for `projectServices.refresh.api: "business"`. The host posts to `/background/register`, then `/background/run` when due. The sample writes `latest-run.json` to the assigned project data directory and returns a `nextRunAt` five minutes later. Forward `X-Pinory-Context` unchanged on related Host API calls. Turning off the background service cancels the schedule; it does not disable foreground calculation.

## Use a native binary

Build Go for the real target, for example `go build -o bin/backend-win32-x64.exe backend.go` for Windows x64. Set `serverApis.business.process` to the packaged executable:

```json
{ "entry": "./bin/backend-{platform}-{arch}{exe}" }
```

Remove the Python `command` and `environment` when publishing the native variant. Renaming a binary does not change its architecture or OS. End users do not need Go. Other languages can implement the same readiness and HTTP contract. See [backends](../../extension-backends.md).
