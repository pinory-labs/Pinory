import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

const testHome = mkdtempSync(join(tmpdir(), "pinory-provider-delete-"));
process.env.PINORY_HOME = testHome;
const { deleteProviderConfig, readModelsConfig } = await import("./model-config.ts");
const modelsFile = join(testHome, ".pi", "models.json");
mkdirSync(dirname(modelsFile), { recursive: true });

after(() => {
  assert.equal(dirname(testHome), resolve(tmpdir()));
  rmSync(testHome, { recursive: true, force: true });
});

test("deletes a provider with all nested models and overrides while preserving other configuration", () => {
  const survivor = {
    name: "Keep",
    api: "openai-responses",
    apiKey: "keep-key",
    models: [{ id: "shared-model", customModelOption: true }],
    customProviderOption: { untouched: true }
  };
  const pinory = {
    providerProfiles: { remove: "openai", keep: "openai" },
    chatModelPreferences: { remove: { defaultModel: "removed" }, keep: { defaultModel: "shared-model" } },
    capabilityModels: {
      embedding: { defaultModel: "remove/embedding", models: [{ provider: "remove", id: "embedding" }, { provider: "keep", id: "surviving-embedding" }] },
      rerank: { defaultModel: "keep/rank", models: [{ provider: "keep", id: "rank" }] },
      transcription: { defaultModel: "remove/missing" }
    },
    customOption: true
  };
  writeFileSync(modelsFile, JSON.stringify({
    providers: {
      remove: {
        apiKey: "remove-key",
        models: [{ id: "shared-model" }, { id: "second-model" }],
        modelOverrides: { "built-in-model": { contextWindow: 10000 } }
      },
      keep: survivor
    },
    pinory,
    customTopLevelOption: { untouched: true }
  }));

  const result = deleteProviderConfig("remove");
  const stored = JSON.parse(readFileSync(modelsFile, "utf8"));
  const { apiKey, ...publicSurvivor } = survivor;
  assert.deepEqual(stored, {
    providers: { keep: publicSurvivor },
    pinory: { ...pinory, providerProfiles: { keep: "openai" }, chatModelPreferences: { keep: { defaultModel: "shared-model" } },
      capabilityModels: { ...pinory.capabilityModels, embedding: { defaultModel: "", models: [{ provider: "keep", id: "surviving-embedding" }] }, transcription: { defaultModel: "" } } },
    customTopLevelOption: { untouched: true }
  });
  assert.deepEqual(result.providers.map((provider) => provider.name), ["keep"]);
  assert.equal(result.providers[0].credentialConfigured, true);
  assert.equal(result.providers[0].apiKey, "");
  assert.equal(result.providers[0].models[0].id, "shared-model");
  assert.equal(result.capabilityModels.embedding.models.length, 1);
});

test("deletes the final provider and persists an empty providers object", () => {
  writeFileSync(modelsFile, '\ufeff{\n// Local provider\n"providers":{"last":{"models":[{"id":"last-model"}]}}\n}');
  const result = deleteProviderConfig("last");
  assert.deepEqual(JSON.parse(readFileSync(modelsFile, "utf8")), { providers: {} });
  assert.deepEqual(result.providers, []);
  assert.deepEqual(readModelsConfig().providers, []);
});

test("can delete a provider with no models or connection credentials", () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: { empty: {} } }));
  assert.deepEqual(deleteProviderConfig("empty").providers, []);
});

test("rejects empty or unknown provider names without rewriting the file", () => {
  const source = '{"providers":{"keep":{"models":[{"id":"keep-model"}]}}}';
  writeFileSync(modelsFile, source);
  for (const name of ["", "   ", "missing", "toString", "__proto__"]) {
    assert.throws(() => deleteProviderConfig(name), /供应商名称不能为空|供应商不存在/);
    assert.equal(readFileSync(modelsFile, "utf8"), source);
  }
});

test("leaves invalid configuration untouched when deletion fails", () => {
  for (const source of ['{"providers":', '{"providers":[]}']) {
    writeFileSync(modelsFile, source);
    assert.throws(() => deleteProviderConfig("keep"));
    assert.equal(readFileSync(modelsFile, "utf8"), source);
  }
});

test("does not create models.json when deleting from an unconfigured installation", () => {
  rmSync(modelsFile);
  assert.throws(() => deleteProviderConfig("missing"), /供应商不存在/);
  assert.equal(existsSync(modelsFile), false);
});
