<template>
  <section v-if="fields.length" class="capability-parameter-settings">
    <div class="parameter-settings-header">
      <strong>默认参数</strong>
      <button type="button" :disabled="!model.defaults" @click="model.defaults = undefined">清空默认参数</button>
    </div>
    <div class="model-card-grid capability-model-grid">
      <label v-for="field in visibleFields" :key="field.key" class="field-line" :class="{ 'wide-field': field.multiline }">
        <span>{{ field.label }}</span>
        <select v-if="field.options" :value="displayValue(field)" :data-default-field="field.key" @change="updateDefault(field, $event)">
          <option value="">跟随服务默认设置</option>
          <option v-for="value in field.options" :key="String(value)" :value="String(value)">{{ optionLabel(field.key, value) }}</option>
        </select>
        <textarea v-else-if="field.multiline" :value="displayValue(field)" :data-default-field="field.key" :placeholder="field.placeholder"
          rows="2" @input="updateDefault(field, $event)"></textarea>
        <input v-else :value="displayValue(field)" :data-default-field="field.key"
          :type="field.type === 'number' || field.type === 'integer' ? 'number' : 'text'"
          :min="field.minimum" :max="field.maximum" :step="field.type === 'integer' ? 1 : field.type === 'number' ? 'any' : undefined"
          :list="field.key === 'voice' ? voiceListId : undefined" :placeholder="field.placeholder" @input="updateDefault(field, $event)" />
        <small v-if="field.unsupported">当前模型不支持此参数，生成时会忽略；可清空已保存的设置。</small>
      </label>
    </div>
    <button v-if="advancedFields.length" type="button" class="parameter-more" @click="showAdvanced = !showAdvanced">{{ showAdvanced ? "收起高级参数" : "更多参数（" + advancedFields.length + "）" }}</button>
    <datalist :id="voiceListId"><option v-for="voice in voices" :key="voice" :value="voice" /></datalist>
    <p class="settings-note">本次对话指定的参数优先；未设置时使用模型或服务默认值。</p>
    <p v-if="kind === 'imageGeneration' || kind === 'videoGeneration'" class="settings-note">参数按当前协议和模型能力显示；适配结果会返回说明。</p>
    <p v-if="kind === 'textToSpeech'" class="settings-note">可填写自定义音色 ID；配音指令只会发送给支持它的协议。</p>
    <p v-if="kind === 'speechToText'" class="settings-note">识别语言留空时自动识别。</p>
    <p v-if="model.api === 'fal-images' || model.api === 'fal-videos'" class="settings-note">FAL 模型 ID 使用完整接口路径或视频系列 ID，可点击“拉取”选择。</p>
    <p v-if="model.api === 'google-speech'" class="settings-note">Gemini 原生音频保存为 WAV 或 PCM。</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, useId } from "vue";
import type { CapabilityModelConfig, ModelCapabilityKind } from "../app/types";
import { resolveMediaCapabilities, generationParameterTypes, type GenerationParameter, type GenerationParameterRule } from "../../shared/media-capabilities";
import { speechParameterRules } from "../../shared/provider-capabilities";
type DefaultField = GenerationParameterRule & { key: string; label: string; placeholder?: string; options?: (string | number | boolean)[]; multiline?: boolean; unsupported?: boolean };
const props = defineProps<{ model: CapabilityModelConfig; kind: ModelCapabilityKind }>();
const voiceListId = useId();
const voices = computed(() => speechParameterRules(props.model.api).voice?.voices ?? []);
const labels: Record<string, string> = {
  model: "图片工具模型 ID", input_fidelity: "参考图保真度", moderation: "内容审核级别", watermark: "水印", watermark_enabled: "水印", prompt_extend: "自动扩写提示词", camera_fixed: "固定镜头", return_last_frame: "返回尾帧",
  size: '尺寸 / 分辨率', aspectRatio: '画面比例', durationSeconds: '时长（秒）', quality: '图片质量', format: '图片格式',
  background: '背景', outputCompression: '输出压缩率（0–100）', seed: '随机种子', negativePrompt: '负面提示词',
  audio: '生成音频', count: '图片数量', creativity: '创意程度', upscale: '生成后放大（另计费用）',
  num_inference_steps: '推理步数', guidance_scale: '引导强度', enable_safety_checker: '安全检查', enable_prompt_expansion: '提示词扩写',
  expand_prompt: '提示词扩写', enable_web_search: '联网搜索', limit_generations: '限制生成数量', sync_mode: '同步输出',
  safety_tolerance: '安全容忍度', rendering_speed: '渲染速度', style: '风格', thinking_level: '思考程度', system_prompt: '系统提示词',
  acceleration: '加速模式', colors: '颜色列表（JSON）', background_color: '背景颜色（JSON）', image_style_references: '风格参考（JSON）',
  styles: 'Krea 训练风格列表（JSON）', moodboards: 'Krea 情绪板列表（JSON）'
};
function savedValue(key: string): unknown {
  const defaults = props.model.defaults as Record<string, unknown> | undefined;
  return key.startsWith('native.') ? props.model.defaults?.nativeParameters?.[key.slice(7)] : defaults?.[key];
}
function field(key: string, label: string, rule: GenerationParameterRule | undefined): DefaultField {
  const saved = savedValue(key);
  const type = rule?.type ?? generationParameterTypes[key as GenerationParameter] ?? 'string';
  const options = type === 'boolean' ? [true, false] : rule?.values ? [...rule.values] : undefined;
  if (options && (typeof saved === 'string' || typeof saved === 'number' || typeof saved === 'boolean') && !options.includes(saved)) options.unshift(saved);
  return { ...rule, key, label, type, options, unsupported: !rule, multiline: type === 'json' || ['prompt', 'instructions', 'negativePrompt', 'native.system_prompt'].includes(key),
    placeholder: type === 'json' ? '填写 JSON 数组或对象；留空清除' : '留空使用默认值' };
}
const fields = computed<DefaultField[]>(() => {
  if (props.kind === 'embedding') return [];
  if (props.kind === 'textToSpeech' || props.kind === 'speechToText') {
    const rules = speechParameterRules(props.model.api);
    const keys = [...new Set([...Object.keys(rules), ...Object.keys(props.model.defaults ?? {})])].filter(key => key !== 'nativeParameters');
    return keys.map(key => ({ ...field(key, rules[key]?.label ?? labels[key] ?? key, rules[key]), placeholder: rules[key]?.defaultValue ? '默认：' + rules[key].defaultValue : '留空使用默认值' }));
  }
  const { parameters, nativeParameters } = resolveMediaCapabilities(props.model);
  const keys = [...new Set([...Object.keys(parameters), ...Object.keys(props.model.defaults ?? {})])].filter(key => key !== 'nativeParameters');
  const common = keys.filter(key => parameters[key as GenerationParameter] || savedValue(key) !== undefined)
    .map(key => field(key, labels[key] ?? key, parameters[key as GenerationParameter] || undefined));
  const nativeKeys = [...new Set([...Object.keys(nativeParameters), ...Object.keys(props.model.defaults?.nativeParameters ?? {})])];
  return [...common, ...nativeKeys.map(key => field('native.' + key, labels[key] ?? key, nativeParameters[key]))];
});
const showAdvanced = ref(false);
const commonKeys = new Set(["size", "aspectRatio", "quality", "durationSeconds", "voice", "format", "speed", "language"]);
const advancedFields = computed(() => fields.value.filter(field => !commonKeys.has(field.key) || field.unsupported));
const visibleFields = computed(() => showAdvanced.value ? fields.value : fields.value.filter(field => commonKeys.has(field.key) && !field.unsupported));
function displayValue(field: DefaultField): string | number {
  const value = savedValue(field.key);
  return value === undefined ? '' : field.type === 'json' ? JSON.stringify(value) : typeof value === 'boolean' ? String(value) : value as string | number;
}
function updateDefault(field: DefaultField, event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement || input instanceof HTMLTextAreaElement)) return;
  const defaults: Record<string, unknown> = { ...props.model.defaults };
  const native = field.key.startsWith('native.');
  const key = native ? field.key.slice(7) : field.key;
  const target: Record<string, unknown> = native ? { ...props.model.defaults?.nativeParameters } : defaults;
  input.setCustomValidity('');
  if (!input.value.trim()) delete target[key];
  else {
    try {
      const value = field.type === 'json' ? JSON.parse(input.value) : field.type === 'boolean' ? input.value === 'true' : field.type === 'number' || field.type === 'integer' ? Number(input.value) : input.value;
      if (field.type === 'json' && (!value || typeof value !== 'object')) throw new Error('请填写 JSON 数组或对象');
      target[key] = value;
    } catch { input.setCustomValidity('请填写有效的 JSON 数组或对象'); input.reportValidity(); return; }
  }
  if (native) { if (Object.keys(target).length) defaults.nativeParameters = target; else delete defaults.nativeParameters; }
  props.model.defaults = Object.keys(defaults).length ? defaults : undefined;
}
function optionLabel(key: string, value: string | number | boolean) {
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (key === 'durationSeconds') return value + ' 秒';
  if (key === 'format') return String(value).toUpperCase();
  const translations: Record<string, string> = { auto: '自动', low: '低', medium: '中', high: '高', standard: '标准', hd: '高清', opaque: '不透明', transparent: '透明' };
  return translations[String(value)] ?? value;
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
.parameter-more { margin-top: 10px; padding: 5px 10px; color: #475569; background: #f8fafc; border: 1px solid #dbe4ef; border-radius: 7px; font: inherit; font-size: 12px; cursor: pointer; }
:global(.app-shell.dark) .parameter-more { color: #d1d5db; background: #18212d; border-color: #334155; }
:global(.app-shell.dark) .parameter-settings-header button { color: #d1d5db; background: #18212d; border-color: #334155; }
</style>
