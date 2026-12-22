# Backends and Host API v1

**English** · [简体中文](extension-backends.zh-CN.md)

Use business HTTP for a page to call its own backend; expose MCP tools when an Agent should call business functions. Use **Host API v1** in the opposite direction, when a backend needs Pinory to do something. The host supplies and checks caller identity. Sharing a business implementation does not make an HTTP endpoint a page tool or authorize an Agent to call it.

A backend may be a managed Node handler or a program in another language implementing the HTTP contract. Install an interpreter or ship a target executable as declared in the [runtime guide](runtime-environments.md). This example declares the process in the manifest:

```json
{
  "serverApis": {
    "business": {
      "transport": "http",
      "process": {
        "command": "python",
        "entry": "./backend.py",
        "environment": { "language": "python", "version": "3.12" },
        "readyTimeoutMs": 30000
      }
    }
  }
}
```

Resolve the entry from the package directory. Bind the business server to the assigned environment and report readiness on stdout only after it can serve requests, for example:

```text
PINORY_READY {"port":43123}
```

Implement bounded request bodies, streaming and cancellation where appropriate. Do not start heavy work just to display an app's static page. An active request, stream or registered background service has an owner. After use, idle app modules can remain warm for five minutes, plugins for one minute, with at most eight idle modules. Stop services and process trees when their package is disabled, reloaded or uninstalled.

## Call the host

Read `PINORY_HOST_URL`, `PINORY_HOST_TOKEN`, `PINORY_PACKAGE_DIR` and `PINORY_DATA_DIRS` from the managed execution environment. Send `Authorization: Bearer <PINORY_HOST_TOKEN>`. Propagate the injected `X-Pinory-Context` **unchanged** when calling on behalf of the current business request. Do not persist it or accept an identity from a user-supplied body. A call without that header runs under the instance background context, not the originating chat.

`GET /v1/context` returns the bound identity and data directories. `POST /v1/call/{method}` accepts a JSON object and normally returns `{result:...}`. Failures return non-2xx and `{error:{message}}`. Use `Accept: text/event-stream` for supported incremental results. `GET /v1/events` carries events such as `agent.update`, `activity.cancel`, `command.output` and `command.end`. Resume with `Last-Event-ID`; after `reset`, reread current state. Never replay business writes just because the stream reconnected.

| Method | Arguments and behavior |
| --- | --- |
| `runtime.context` | `{}`. Returns trusted project, Agent and session identifiers when available. |
| `services.list` | `{awaitDelegations?,retryDelegations?,refresh?,withStatus?}`. Returns marketplace sources without credentials. `withStatus: true` returns `{items,connected}` instead of an array. `refresh: true` revalidates the account directory on manual refresh. |
| `services.request` | `{sourceId,scope,path,method?,body?}`. Request an endpoint of a discovered marketplace with a target-scoped credential. |
| `services.packages` | `installed`, `compatibility`, `preview`, `install` or `publish`. See [accounts and marketplaces](service-accounts.md). |
| `services.authorization` | `{sourceId,action,delivery?}` for the calling extension’s own product. Use `inspect` to check eligibility, `acquire` to start or renew protected work, `release` when done, `context` to link a merchant identity, and `activate` or `deactivate` for a device license. `inspect` and `acquire` accept `delivery: "online"` or `"offline"`. |
| `sessions.list` | `{agentId,cursor?,limit?}`. Registered project Agents only; default 100, maximum 200 metadata records. No transcript bodies. |
| `sessions.read` | `{agentId,sessionId,offset?,limit?}`. UTF-8 byte offsets; default and maximum 262144 bytes plus up to three to finish a character. Continue at `nextOffset`. Accepts IDs, not paths. |
| `platform.capabilities` | `{}`. Query platform capabilities. |
| `config.read` | `{}`. Read this extension's configuration state. |
| `data.changed` | `{sharedFiles?:boolean}`. Notify listeners of a change to the extension's data. |
| `files.request` | Perform an authorized file operation. Parameters include `action`, `path`, `paths`, `destination` and `expectedVersion`, as appropriate. |
| `files.sources` | Manage, browse, accept, decline or revoke sources under the current identity. Browsing and saving also require file-read permission. |
| `files.path` | Convert an array between native paths and stable references; returns paths in request order. |
| `collaboration.start` | `{messageId,instruction,agents:[{agentId}]}`. Requires permission to collaborate. Does not grant file access. |
| `collaboration.read/cancel` | `{taskId,branchId?}`. Read or stop the source's task, without calling a model. |
| `collaboration.dispatch` | `{taskId,assignments}`. Register assignments and return their IDs. |
| `collaboration.wait` | `{taskId,branchIds?}`. Wait for registered work. Cancelling the wait does not cancel assignments. |
| `activity.update` | `{item,cancellationId?}`. Cancellation produces an `activity.cancel` event. |
| `activity.list` | `{}`. List this extension's activities. |
| `activity.read/cancel` | `{key}`. Mark an activity as read or cancel it. `read` does not fetch its body. |
| `background.schedule/cancel` | Register/update a project schedule, or cancel with `{serviceId,planId}`. |
| `background.bindAccount/unbindAccount` | `{namespace,accountId}`. Bind or release the owning project for this extension account. |
| `locks.acquire/release` | Acquire with `{key,wait?}`, release with `{lease}` in `finally`. Scoped to project and extension. |
| `agent.list` | `{}`. List registered project Agents. Does not grant Agent management. |
| `agent.capture/release` | Capture an origin with the appropriate source options; release with `{originId}`. |
| `agent.start` | Submit text and optional Agent, session, origin, context, output or tool options. Scheduled calls may submit a stable `background.stepId` for a durable receipt. |
| `agent.read/cancel` | `{requestId}`. Access the caller's own job only. |
| `ai.capture` | `{sessionId,enabled}`. Set capture for the specified session. |
| `ai.generate/fork` | JSON arguments corresponding to the Node API. Use SSE for deltas; cancellation propagates from the host. |
| `browser.call` | `{name,args?,options?}`. Invoke a supported browser operation. |
| `browser.panel/openDisplay/readDisplay/writeDisplay/closeDisplay` | Browser app panel/display operations. IDs and tickets are bound to the owning project and app. |
| `interaction.request` | Request user input with cancellation support. |
| `secrets.unlock` | Request an unlock for an authorized provider; does not transfer provider ownership. |
| `command.run` | JSON form of `security.runCommand`; normal authorization and environment preparation apply. |
| `command.start` | `{id,request}`. Up to 32 commands per instance; IDs are 1–80 alphanumeric, `_` or `-` characters. |
| `command.write/stop` | Write `{id,data}` (base64, maximum 256 KiB encoded) or stop with `{id}`. Output and completion are events. |

The [OpenAPI schema](schemas/host-api-v1.openapi.json) is shared across languages. Use the [HTTP process example](examples/http-process-app/README.md) for a working server, MCP adapter and background callbacks. HTTP does not automatically mirror every Node helper or give a process another worker's native mounts.

## Start an HTTP process

Choose either `process` or a module `entry`/`handler` on the API declaration. A process has its own required package-relative `entry`; `args` are arguments **after** that entry. Declare an `environment` for the interpreter, override it with `command` if needed, or omit both for a self-contained executable. A path such as `./bin/backend-{platform}-{arch}{exe}` selects the executable for the target. The working directory is the project root; locate packaged assets using `PINORY_PACKAGE_DIR`, and private writable data using the `PINORY_DATA_DIRS` JSON map.

Bind to `127.0.0.1` with `PINORY_PORT=0`. Let the OS allocate the port, then print the actual port in the readiness line and flush stdout. `readyTimeoutMs` defaults to 30 seconds and accepts 100–300000 milliseconds; runtime preparation is separate. The host can allow up to ten minutes for preparation and startup, followed by a separate two-minute deadline for the dispatched HTTP request. If a write fails after dispatch, check the business result before retrying.

## Route requests from the page

Append the API name and route to the view's `context.pinory.httpBaseUrl`. For example, `fetch(context.pinory.httpBaseUrl + "business/calculate", options)` sends `/calculate` to the business server. Use `fetch` for raw HTTP, including binary data and streams; `client.request()` expects its own result/NDJSON contract. A process must handle HTTP/1.1 chunked bodies, including requests without `Content-Length`. Host login cookies and bearer credentials are not forwarded to the business process.

### Hosted UI address and transport rules

The UI bridge supplies `context.pinory.httpBaseUrl` for the current App view. Treat it as the only authority for the business route's host, path and public transport. A view is commonly rendered in a sandboxed `srcdoc`; its `location`, `location.host` and `location.protocol` do not describe the public Pinory address. Do not derive a business URL from them, and do not hard-code a public host, port or scheme.

Build every business URL from that base:

```js
const businessUrl = new URL("business/calculate", context.pinory.httpBaseUrl);
const response = await fetch(businessUrl, options);

function businessWebSocketUrl(httpBaseUrl, path) {
  const url = new URL(path, httpBaseUrl);
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:") url.protocol = "ws:";
  else throw new Error("The business base must use HTTP or HTTPS");
  return url;
}

const socket = new WebSocket(
  businessWebSocketUrl(context.pinory.httpBaseUrl, "business/events/ws")
);
```

This rule applies to WebSocket, Server-Sent Events, streaming fetches and any other browser connection to an App backend. The backend still listens on the host-assigned local port; the browser uses the host route under `httpBaseUrl`, never the process port directly. If a live connection is optional, its failure must leave the page usable and must not prevent the initial render. Reconnect by reading authoritative business state first; do not replay a write whose result is unknown.

When testing an App, exercise the same built page in an HTTPS hosted view and an HTTP local view. A page that only works when opened as a standalone file or by reading `location.protocol` is not Pinory-compatible.

A standalone `connection: "page"` view that deliberately has no UI bridge has no business backend contract. It must either remain self-contained or change to a connected App view before using `httpBaseUrl`.

A process may accept WebSocket upgrades on the same port. Construct the URL under `httpBaseUrl` as above. A Node module instead declares its upgrade export with `websocket`. On reconnect, read current business state before attempting further writes.

## Transfer project files

`files.request({action:"stat",path})` fetches metadata for one authorized object without opening the parent directory. `list` returns `entries` and an optional `nextCursor`; rows already include `canWrite` and `canDelete`. Avoid inspecting every returned row a second time. The flags describe the current listing; the host checks authorization again on actual use. On `DIRECTORY_CURSOR_EXPIRED`, reopen the directory. When a search returns `truncated: true`, tell the caller that there may be more matches.

To upload bytes, send `POST /v1/files/upload?path=reports/new.bin` with the same bearer and request context as a Host API call. Send a raw binary body; a successful response contains `{result:{path,bytes}}`. An existing file is not overwritten. Handle `413` for the per-file limit and `429` for concurrent uploads. For Node, use `host.files.upload({path,body,contentLength?,signal?})` with an async iterable of binary chunks.

Persist project-relative paths, `pinory-data://` or `pinory-share://` references. `files.path` can resolve an authorized native path for the current execution only. An isolated HTTP process without a native source view can receive `SOURCE_UNSUPPORTED`; use `files.request` for managed access. See [file sources](file-sources.md) for scope and revocation.

## Expose an HTTP route as an Agent tool

Declare an MCP server with an `adapter` referring to a business API from the same package:

```json
{
  "mcp": { "servers": { "main": {
    "transport": "streamable-http", "protocolVersion": "2026-07-28",
    "adapter": { "api": "business", "tools": [{
      "name": "calculate", "description": "Calculate a total in cents",
      "inputSchema": { "type": "object", "properties": {
        "quantity": { "type": "integer" }, "unitPriceCents": { "type": "integer" }
      }, "required": ["quantity", "unitPriceCents"] },
      "path": "/calculate", "annotations": { "readOnlyHint": true }
    }] }
  } } }
}
```

The adapter accepts only explicitly listed POST routes and cannot be combined with a module handler, command or external URL on the same server. A JSON object response is returned as `structuredContent` as well as text. Non-2xx responses are tool errors; results are limited to 4 MiB. A page can still be served directly without opening an MCP connection.
