import assert from "node:assert/strict";
import test from "node:test";
import { mergeCapabilityRequestDefaults, readCapabilityRequestDefaults } from "./capability-request-defaults.ts";

test("call parameters override saved defaults without inventing missing options or mutating settings", () => {
  const defaults = { size: "2K", quality: "high", aspectRatio: "16:9" };
  const requested = { size: "4K", quality: undefined, aspectRatio: " ", prompt: "draw" };
  assert.deepEqual(mergeCapabilityRequestDefaults(defaults, requested), {
    size: "4K", quality: "high", aspectRatio: "16:9", prompt: "draw"
  });
  assert.equal(requested.quality, undefined);
  assert.equal(defaults.size, "2K");
  assert.deepEqual(mergeCapabilityRequestDefaults(undefined, {}), {});
  assert.deepEqual(mergeCapabilityRequestDefaults({ durationSeconds: 8 }, { durationSeconds: 0 }), { durationSeconds: 0 });
});

test("saved defaults are validated for their capability kind and blank settings remain unset", () => {
  assert.deepEqual(readCapabilityRequestDefaults({ voice: " custom-voice ", format: "WAV" }, "textToSpeech"), {
    voice: "custom-voice", format: "wav"
  });
  assert.equal(readCapabilityRequestDefaults({ voice: " " }, "textToSpeech"), undefined);
  assert.deepEqual(readCapabilityRequestDefaults({ language: "zh", prompt: "names" }, "speechToText"), { language: "zh", prompt: "names" });
  assert.throws(() => readCapabilityRequestDefaults({ voice: "alloy" }, "imageGeneration"), /不支持默认参数 voice/);
  assert.throws(() => readCapabilityRequestDefaults({ size: "2K" }, "embedding"), /不支持默认参数 size/);
  assert.throws(() => readCapabilityRequestDefaults({ format: "mp4" }, "textToSpeech"), /语音格式无效/);
  assert.throws(() => readCapabilityRequestDefaults({ language: 42 }, "speechToText"), /必须是字符串/);
  for (const durationSeconds of [0, -1, NaN, Infinity, "8"]) {
    assert.throws(() => readCapabilityRequestDefaults({ durationSeconds }, "videoGeneration"), /必须是正数/);
  }
});
