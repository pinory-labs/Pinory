<template>
  <section v-if="fields.length" class="capability-parameter-settings">
    <div class="parameter-settings-header">
      <strong>默认参数</strong>
      <button type="button" :disabled="!model.defaults" @click="model.defaults = undefined">清空默认参数</button>
    </div>
    <div class="model-card-grid capability-model-grid">
      <label
        v-for="field in fields"
        :key="field.key"
        class="field-line"
        :class="{ 'wide-field': field.key === 'prompt' }"
      >
        <span>{{ field.label }}</span>
        <select
          v-if="field.options"
          :value="model.defaults?.[field.key] ?? ''"
          :data-default-field="field.key"
          @change="updateDefault(field.key, $event)"
        >
          <option value="">跟随服务默认设置</option>
          <option v-for="value in field.options" :key="value" :value="value">{{ optionLabel(field.key, value) }}</option>
        </select>
        <textarea
          v-else-if="field.key === 'prompt'"
          :value="model.defaults?.prompt ?? ''"
          :data-default-field="field.key"
          :placeholder="field.placeholder"
          rows="2"
          @input="updateDefault(field.key, $event)"
        ></textarea>
        <input
          v-else
          :value="model.defaults?.[field.key] ?? ''"
          :data-default-field="field.key"
          :type="field.key === 'durationSeconds' ? 'number' : 'text'"
          :min="field.minimum"
          :max="field.maximum"
          :step="field.key === 'durationSeconds' ? 1 : undefined"
          :list="field.key === 'voice' ? voiceListId : undefined"
          :placeholder="field.placeholder"
          @input="updateDefault(field.key, $event)"
        />
        <small v-if="field.unsupported">当前模型不支持此参数，生成时会忽略；可清空已保存的设置。</small>
      </label>
    </div>
    <datalist :id="voiceListId">
      <option v-for="voice in voices" :key="voice" :value="voice" />
    </datalist>
    <p class="settings-note">本次对话指定的参数优先；未设置时使用服务默认值。</p>
    <p v-if="kind === 'imageGeneration' || kind === 'videoGeneration'" class="settings-note">尺寸、比例和时长的调整会返回说明。</p>
    <p v-if="kind === 'textToSpeech'" class="settings-note">可选择常用音色或填写自定义音色 ID。</p>
    <p v-if="kind === 'speechToText'" class="settings-note">识别语言留空时自动识别；词汇提示可填写人名、品牌名等专有名词。</p>
  </section>
</template>

<script setup lang="ts">
import { computed, useId } from "vue";
import type { CapabilityModelConfig, ModelCapabilityKind } from "../app/types";
import { speechAudioFormats, type CapabilityRequestDefaults } from "../../shared/capability-request-defaults";
import { resolveMediaCapabilities, type GenerationParameter } from "../../shared/media-capabilities";

type DefaultField = {
  key: keyof CapabilityRequestDefaults;
  label: string;
  placeholder?: string;
  options?: (string | number)[];
  minimum?: number;
  maximum?: number;
  unsupported?: boolean;
};

const props = defineProps<{ model: CapabilityModelConfig; kind: ModelCapabilityKind }>();
const voiceListId = useId();
const voices = ['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'fable', 'marin', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];
const mediaFields: DefaultField[] = [
  { key: 'size', label: '尺寸 / 分辨率', placeholder: '例如 1024x1024、2K、720P；留空使用默认值' },
  { key: 'aspectRatio', label: '画面比例', placeholder: '例如 16:9、1:1；留空使用默认值' },
  { key: 'durationSeconds', label: '时长（秒）', placeholder: '留空使用默认时长' },
  { key: 'quality', label: '图片质量', placeholder: '留空使用默认质量' },
  { key: 'format', label: '图片格式', placeholder: '留空使用默认格式' }
];

const fields = computed<DefaultField[]>(() => {
  if (props.kind === 'textToSpeech') return [
    { key: 'voice', label: '音色', placeholder: '如 alloy，或自定义音色 ID' },
    { key: 'format', label: '音频格式', options: [...speechAudioFormats] }
  ];
  if (props.kind === 'speechToText') return [
    { key: 'language', label: '识别语言', placeholder: '如 zh、en；留空自动识别' },
    { key: 'prompt', label: '转写词汇提示', placeholder: '填写专有名词，帮助准确转写；可留空' }
  ];
  if (props.kind !== 'imageGeneration' && props.kind !== 'videoGeneration') return [];
  const { parameters } = resolveMediaCapabilities(props.model);
  return mediaFields.flatMap(field => {
    if (props.kind === 'imageGeneration' && field.key === 'durationSeconds') return [];
    if (props.kind === 'videoGeneration' && (field.key === 'quality' || field.key === 'format')) return [];
    const rule = parameters[field.key as GenerationParameter];
    const saved = props.model.defaults?.[field.key];
    if (!rule && saved === undefined) return [];
    const options = rule ? rule.values ? [...rule.values] : undefined : saved === undefined ? [] : [saved];
    // Keep existing custom values visible so changing models never hides an uncleared preference.
    if (options && saved !== undefined && !options.includes(saved)) options.unshift(saved);
    return [{ ...field, options, minimum: rule ? rule.minimum : undefined, maximum: rule ? rule.maximum : undefined, unsupported: !rule }];
  });
});

function updateDefault(key: keyof CapabilityRequestDefaults, event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement || input instanceof HTMLTextAreaElement)) return;
  const defaults = { ...props.model.defaults };
  if (!input.value.trim()) delete defaults[key];
  else if (key === 'durationSeconds') defaults.durationSeconds = Number(input.value);
  else defaults[key] = input.value;
  props.model.defaults = Object.keys(defaults).length ? defaults : undefined;
}

function optionLabel(key: keyof CapabilityRequestDefaults, value: string | number) {
  if (key === 'durationSeconds') return `${value} 秒`;
  if (key === 'format') return String(value).toUpperCase();
  const qualityLabels: Record<string, string> = { auto: '自动', low: '低', medium: '中', high: '高', standard: '标准', hd: '高清' };
  return key === 'quality' ? qualityLabels[String(value)] ?? value : value === 'auto' ? '自动' : value;
}
</script>

<style scoped>
.capability-parameter-settings { margin-top: 16px; }
.parameter-settings-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.parameter-settings-header button {
  height: 28px;
  padding: 0 8px;
  color: #64748b;
  background: #f8fafc;
  border: 1px solid #dbe4ef;
  border-radius: 7px;
  font: inherit;
  font-size: 12px;
}
.parameter-settings-header button:disabled { opacity: 0.5; }
:global(.app-shell.dark) .parameter-settings-header button { color: #d1d5db; background: #18212d; border-color: #334155; }
</style>
