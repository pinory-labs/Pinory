import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readPluginManifest, resolvePluginSecrets } from "./plugin-manifest.ts";

test("plugin manifest parses SecretRef permissions and provider declarations fail closed", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-secret-manifest-"));
  try {
    writeFileSync(join(root, "plugin.json"), JSON.stringify({
      id: "demo",
      secretProvider: { provider: "Local", entry: "./provider.ts", factory: "createProvider" },
      secrets: {
        permissions: [
          {
            secretRef: { source: "provider", provider: "Local", id: "local://vault/123" },
            actions: ["browser_type", "browser_type", "bad action"]
          },
          {
            secretRef: { source: "inline", provider: "local", id: "plaintext" },
            actions: ["browser_type"]
          },
          {
            secretRefConfig: "credentials.password",
            actions: ["browser_type"]
          },
          {
            secretRefConfig: "__proto__.password",
            actions: ["browser_type"]
          },
          {
            secretRefProvider: "*",
            actions: ["browser_type", "browser_type"]
          },
          {
            secretRefProvider: "bad provider",
            actions: ["browser_type"]
          }
        ]
      }
    }), "utf8");
    const manifest = readPluginManifest(root);
    assert.deepEqual(manifest.secretProvider, {
      provider: "local",
      entry: "./provider.ts",
      factory: "createProvider"
    });
    assert.deepEqual(manifest.secrets?.permissions, [
      {
        secretRef: { source: "provider", provider: "local", id: "local://vault/123" },
        actions: ["browser_type"]
      },
      {
        secretRefConfig: "credentials.password",
        actions: ["browser_type"]
      },
      {
        secretRefProvider: "*",
        actions: ["browser_type"]
      }
    ]);
    assert.deepEqual(resolvePluginSecrets(manifest.secrets, {
      credentials: {
        password: { source: "provider", provider: "local", id: "local://vault/456" }
      }
    }), {
      permissions: [
        {
          secretRef: { source: "provider", provider: "local", id: "local://vault/123" },
          actions: ["browser_type"]
        },
        {
          secretRef: { source: "provider", provider: "local", id: "local://vault/456" },
          actions: ["browser_type"]
        },
        {
          provider: "*",
          actions: ["browser_type"]
        }
      ]
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
