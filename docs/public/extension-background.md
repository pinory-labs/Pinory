# Schedule and run background work

**English** · [简体中文](extension-background.zh-CN.md)

**Enable** allows the current project to use the extension. **Auto-run** allows its declared `projectServices` to start for schedules or listeners without opening a page. Keep ordinary foreground functionality usable when Auto-run is off. A visible page, a heartbeat or an open MCP connection is not evidence of active business work.

```json
{"enabled":true,"backgroundEnabled":true}
```

## Scheduled and one-time work

Declare a scheduled `projectServices` entry. At registration, use the host scheduling API to describe the next due work. Persist the business inputs in the extension's own data directory. The host wakes the service when due; the worker need not remain alive between runs. Return the next time, or `{nextRunAt:null}` if there is nothing left.

```json
{
  "lifecycle":"project",
  "projectServices": {
    "reminders": {
      "mode":"scheduled",
      "entry":"./background.ts",
      "start":"registerReminders",
      "run":"runReminders"
    }
  }
}
```

Coordinate foreground and background updates with the same data lock or transaction. Release the lock in `finally`. Use stable IDs for work and side effects; a process restart must not cause a second message, payment or model request. Only declare work safe to retry when performing it again is safe.

## Agent continuations

Start a scheduled Agent step under the project's bound identity, store the receipt and return `waitFor`. The scheduler can release its execution slot while waiting. On continuation, consume the receipt under the same execution and source; a changed active session or default Agent must not redirect the result. A JavaScript Promise in memory cannot provide this recovery. See the [working example](examples/scheduled-agent-plugin/README.md).

## Continuous services

Use an explicitly managed project service for a persistent connection. If external accounts must belong to a single project, bind and unbind them through the host rather than starting duplicate listeners. Observe cancellation in requests and loops, close sockets and release held resources in `stop`. A missing background permission is pending or denied according to host policy; it is not silently granted.

After an unexpected exit or startup error, the host retries the continuous service up to three times, with delays of 1, 2 and 4 seconds. A run of at least one minute replenishes that budget. Approving a pending background permission triggers another service check. Settings show failed services and synchronization errors. Reload the package after fixing a repeated startup failure.

Other languages can receive registration and run callbacks on the business API. Preserve the injected `X-Pinory-Context` on related Host API calls. See the [HTTP process example](examples/http-process-app/README.md). Disabling the service or uninstalling its owner cancels its scheduled work. Closing an ordinary page alone is distinct from either operation.
