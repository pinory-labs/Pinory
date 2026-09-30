import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCapabilityModelProtocols,
  type UiCapabilityModelConfig,
  type UiModelCapabilityGroups
} from "./model-config.ts";
import {
  capabilityProtocolKinds,
  capabilityProtocolOptions
} from "../shared/model-capability-protocols.ts";

function createModel(api: string, id = api || "default-protocol"): UiCapabilityModelConfig {
  return {
    id,
    name: id,
    provider: "test",
    api,
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
    authHeader: true,
    imageResponseMode: "auto",
    videoCreateEndpointMode: "auto",
    speechFormatMode: "auto",
    transcriptionFormatMode: "auto",
    input: ["text"],
    output: ["text"],
    dimensions: null,
    timeoutMs: null,
    maxInputImages: null,
    maxInputBytes: null,
    maxInputImageSide: null,
    maxInputImagePixels: null
  };
}

function createGroups(): UiModelCapabilityGroups {
  return Object.fromEntries(capabilityProtocolKinds.map((kind) => [kind, {
    defaultModel: "",
    models: []
  }])) as unknown as UiModelCapabilityGroups;
}

test("capability model validation accepts every registered protocol", () => {
  const groups = createGroups();
  for (const kind of capabilityProtocolKinds) {
    groups[kind].models = capabilityProtocolOptions[kind].map((option) => createModel(option.id));
  }

  assert.doesNotThrow(() => assertCapabilityModelProtocols(groups));
});

test("capability model validation rejects protocols without an executor", () => {
  for (const api of ["plugin-provider", "custom-http", "pi-ai-images"]) {
    const groups = createGroups();
    groups.imageGeneration.models = [createModel(api)];

    assert.throws(
      () => assertCapabilityModelProtocols(groups),
      new RegExp(`协议 ${api} 没有已注册执行器`)
    );
  }
});

test("blank capability protocols resolve to the registered default", () => {
  const groups = createGroups();
  for (const kind of capabilityProtocolKinds) {
    groups[kind].models = [createModel("", `${kind}-default`)];
  }

  assert.doesNotThrow(() => assertCapabilityModelProtocols(groups));
});

test("media declarations cannot expand protocol capabilities or use unknown encodings", () => {
  const groups = createGroups();
  const model = createModel("openai-videos");
  groups.videoGeneration.models = [model];
  model.mediaOperations = ["text", "keyframe"];
  model.referenceImageFormat = "data-url";
  assert.doesNotThrow(() => assertCapabilityModelProtocols(groups));
  model.mediaOperations = ["reference"];
  assert.throws(() => assertCapabilityModelProtocols(groups), /不支持所选输入用途/);
  model.mediaOperations = [];
  model.referenceImageFormat = "base64";
  assert.throws(() => assertCapabilityModelProtocols(groups), /附件传递方式/);
});
