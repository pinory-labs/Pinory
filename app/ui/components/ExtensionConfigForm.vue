<template>
  <div class="plugin-config-form">
    <div v-for="field in fields" :key="field.path" class="plugin-config-field" :class="{ boolean: field.type === 'boolean', wide: field.multiline || ['object', 'array', 'json'].includes(field.type) || field.help.length > 16 }">
      <span><strong>{{ field.label }}</strong><em v-if="field.help">{{ field.help }}</em></span>
      <input v-if="field.type === 'boolean'" type="checkbox" :checked="Boolean(field.value)" @change="input(field, $event)" />
      <select v-else-if="field.type === 'enum'" :value="fieldText(field)" @change="input(field, $event)">
        <option v-if="!field.enumValues.includes('')" value="">默认</option>
        <option v-for="value in field.enumValues" :key="value" :value="value">{{ field.enumLabels[value] ?? value }}</option>
      </select>
      <div v-else-if="field.type === 'array' && field.itemEnumValues.length" class="plugin-model-checklist plugin-array-checklist">
        <label v-for="value in field.itemEnumValues" :key="value"><input type="checkbox" :checked="Array.isArray(field.value) && field.value.includes(value)" @change="arrayInput(field, value, $event)" /><span>{{ field.itemEnumLabels[value] ?? value }}</span><em>{{ value }}</em></label>
      </div>
      <input v-else-if="field.type === 'number' || field.type === 'integer'" type="number" :value="fieldText(field)" @input="input(field, $event)" />
      <select v-else-if="field.path.endsWith('.model.primary')" :value="fieldText(field)" @change="input(field, $event)">
        <option value="">默认模型</option><option v-for="option in modelOptions(field)" :key="option.value" :value="option.value">{{ option.label }} · {{ option.providerLabel || option.provider }}</option>
      </select>
      <details v-else-if="field.path.endsWith('.model.fallbacks')" class="plugin-model-multiselect">
        <summary>{{ fallbackValues(field).length ? `已选 ${fallbackValues(field).length} 个备用模型` : '未选择备用模型' }}</summary>
        <div class="plugin-model-checklist"><label v-for="option in modelOptions(field)" :key="option.value"><input type="checkbox" :checked="fallbackValues(field).includes(option.value)" @change="fallbackInput(field, option.value, $event)" /><span>{{ option.label }}</span><em>{{ option.value }}</em></label><small v-if="!modelOptions(field).length">还没有可选模型。</small></div>
      </details>
      <textarea v-else-if="field.multiline" rows="4" :value="fieldText(field)" :placeholder="field.placeholder" @input="input(field, $event)"></textarea>
      <span v-else-if="field.sensitive" class="secret-input">
        <input :type="visible[field.path] ? 'text' : 'password'" :value="fieldText(field)" :placeholder="field.placeholder" @input="input(field, $event)" />
        <button type="button" :title="visible[field.path] ? '隐藏' : '显示'" @click="visible[field.path] = !visible[field.path]"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button>
      </span>
      <textarea v-else-if="['object', 'array', 'json'].includes(field.type)" rows="5" :value="fieldText(field)" @input="input(field, $event)"></textarea>
      <input v-else type="text" :value="fieldText(field)" :placeholder="field.placeholder" @input="input(field, $event)" />
    </div>
  </div>
</template>
<script setup lang="ts">
import { ref } from "vue";
import { configFieldText as fieldText, readConfigFieldInput, splitModelPatterns, type ExtensionConfigField } from "../app/extension-config";
withDefaults(defineProps<{ fields: ExtensionConfigField[]; modelOptions?: (field: ExtensionConfigField) => { value: string; label: string; provider?: string; providerLabel?: string }[] }>(), { modelOptions: () => [] });
const emit = defineEmits<{ update: [field: ExtensionConfigField, value: unknown] }>();
const visible = ref<Record<string, boolean>>({});
function input(field: ExtensionConfigField, event: Event) { emit('update', field, readConfigFieldInput(field, event.target as HTMLInputElement)); }
function arrayInput(field: ExtensionConfigField, value: string, event: Event) {
  const values = Array.isArray(field.value) ? field.value.filter((item): item is string => typeof item === 'string') : [];
  emit('update', field, toggled(values, value, event));
}
function fallbackValues(field: ExtensionConfigField) { return Array.isArray(field.value) ? field.value.map(String) : splitModelPatterns(fieldText(field)); }
function fallbackInput(field: ExtensionConfigField, value: string, event: Event) { const values = toggled(fallbackValues(field), value, event); emit('update', field, field.type === 'array' ? values : values.join(',')); }
function toggled(values: string[], value: string, event: Event) { return (event.target as HTMLInputElement).checked ? [...values.filter(item => item !== value), value] : values.filter(item => item !== value); }
</script>
