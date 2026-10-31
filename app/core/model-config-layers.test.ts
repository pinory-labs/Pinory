import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "pinory-model-layers-"));
const project = mkdtempSync(join(tmpdir(), "pinory-model-project-"));
process.env.PINORY_HOME = home;
const { readModelsConfig, saveProviderConfig } = await import("./model-config.ts");
const { resourcesDir } = await import("./paths.ts");
const globalModels = join(home, ".pi", "models.json");
const projectModels = join(project, ".pi", "models.json");
mkdirSync(dirname(globalModels), { recursive: true });
mkdirSync(dirname(projectModels), { recursive: true });

after(() => {
  assert.equal(dirname(home), resolve(tmpdir()));
  assert.equal(dirname(project), resolve(tmpdir()));
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("project model configuration overlays global providers while global view excludes project values", () => {
  writeFileSync(globalModels, JSON.stringify({ providers: {
    shared: { name: "Global name", api: "openai-completions", baseUrl: "https://models.example/v1", apiKey: "global-key", models: [{ id: "global-model" }] },
    globalOnly: { api: "openai-completions", baseUrl: "https://models.example/v1", models: [{ id: "global-model" }] }
  } }));
  writeFileSync(projectModels, JSON.stringify({ providers: {
    shared: { name: "Project name" },
    projectOnly: { api: "openai-completions", baseUrl: "https://project.example/v1", models: [{ id: "project-model" }] }
  } }));
  const effective = readModelsConfig(project);
  assert.deepEqual(effective.providers.map(item => item.name), ["globalOnly", "projectOnly", "shared"]);
  assert.equal(effective.providers.find(item => item.name === "shared")?.displayName, "Project name");
  assert.equal(effective.providers.find(item => item.name === "shared")?.source, "project");
  assert.equal(effective.providers.find(item => item.name === "globalOnly")?.source, "global");
  const globalView = readModelsConfig(project, "global");
  assert.deepEqual(globalView.providers.map(item => item.name), ["globalOnly", "shared"]);
  assert.equal(globalView.path, globalModels);
  assert.equal(effective.path, projectModels);
  assert.equal(effective.systemPath, join(resolve(import.meta.dirname, "../../resources"), "models.json"));
});

test("model config writes cannot target Pinory system resources", () => {
  const target = join(resourcesDir, `.pinory-readonly-model-test-${randomUUID()}.json`);
  try {
    assert.throws(() => saveProviderConfig({ name: "fixture", baseUrl: "https://models.example/v1",
      api: "openai-completions", apiKey: "", models: [] }, target), /System model configuration is read-only/);
    assert.equal(existsSync(target), false);
  } finally { rmSync(target, { force: true }); }
});
