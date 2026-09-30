<template>
  <label v-if="kind === 'textToSpeech'" class="field-line">
    音色
    <input
      :value="model.defaults?.voice ?? ''"
      type="text"
      list="capability-speech-voices"
      placeholder="如 alloy，或自定义音色 ID"
      @input="updateDefault('voice', $event)"
    />
    <datalist id="capability-speech-voices">
      <option v-for="voice in voices" :key="voice" :value="voice" />
    </datalist>
  </label>
  <label v-else class="field-line">
    识别语言
    <input
      :value="model.defaults?.language ?? ''"
      type="text"
      placeholder="如 zh、en；留空自动识别"
      @input="updateDefault('language', $event)"
    />
  </label>
</template>

<script setup lang="ts">
import type { CapabilityModelConfig } from "../app/types";

const props = defineProps<{ model: CapabilityModelConfig; kind: 'textToSpeech' | 'speechToText' }>();
const voices = ['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'fable', 'marin', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];

function updateDefault(key: 'voice' | 'language', event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const defaults = { ...props.model.defaults };
  if (input.value.trim()) defaults[key] = input.value;
  else delete defaults[key];
  props.model.defaults = Object.keys(defaults).length ? defaults : undefined;
}
</script>
