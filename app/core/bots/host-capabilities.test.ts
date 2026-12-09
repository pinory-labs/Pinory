import assert from "node:assert/strict";
import { test } from "node:test";
import { resourceAppsDir } from "../paths.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import { botHostCapabilitySources, BotHostCapabilityRuntime } from "./host-capabilities.ts";

function resource(kind: "app" | "plugin", id: string, path: string) {
  return { kind, path, manifest: { id } } as unknown as ExtensionResource;
}

test("ordinary extensions need no Bot adapter and cannot impersonate a trusted host capability", () => {
  assert.deepEqual(botHostCapabilitySources(resource("plugin", "invoice-helper", "/tmp/invoice-helper")), []);
  assert.deepEqual(botHostCapabilitySources(resource("app", "pinory-browser", "/tmp/pinory-browser")), []);
  assert.deepEqual(botHostCapabilitySources(resource("app", "pinory-tasks", "/tmp/pinory-tasks")), []);
});

test("host capabilities are discovered from trusted providers, not package names alone", () => {
  assert.deepEqual(botHostCapabilitySources(resource("app", "pinory-browser", `${resourceAppsDir}/pinory-browser`))
    .map(({ id }) => id), ["browser"]);
  assert.deepEqual(botHostCapabilitySources(resource("app", "pinory-tasks", `${resourceAppsDir}/pinory-tasks`))
    .map(({ id }) => id), ["tasks"]);
});

test("each Bot run exposes only host capability grants issued by its loadout", async () => {
  const empty = new BotHostCapabilityRuntime([], { signal: AbortSignal.timeout(1000) });
  assert.deepEqual(Object.keys(empty.api), []);
  await empty.close();

  assert.throws(() => new BotHostCapabilityRuntime([{ id: "browser", packageDirectory: "/etc" }], {
    signal: AbortSignal.timeout(1000),
  }));
  assert.throws(() => new BotHostCapabilityRuntime([{ id: "tasks" }], { signal: AbortSignal.timeout(1000) }));

  const manage = async () => ({ tasks: [] });
  const tasks = new BotHostCapabilityRuntime([{ id: "tasks" }], {
    signal: AbortSignal.timeout(1000), tasks: { manage },
  });
  assert.equal(tasks.api.botTasks?.manage, manage);
  await tasks.close();
});
