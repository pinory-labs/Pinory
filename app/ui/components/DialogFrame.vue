<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <section ref="panel" class="dialog" :class="[panelClass, { 'settings-dialog': settings, 'dialog-wide': wide }]" role="dialog" aria-modal="true" :aria-labelledby="titleId" tabindex="-1" @keydown="keydown">
      <header class="dialog-header">
        <span class="dialog-title-block"><strong :id="titleId">{{ title }}</strong><span v-if="subtitle" class="dialog-subtitle">{{ subtitle }}</span></span>
        <button type="button" class="dialog-close" title="关闭" aria-label="关闭" @click="emit('close')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
      </header>
      <div class="dialog-body"><slot /></div>
      <footer v-if="$slots.footer" class="dialog-footer"><slot name="footer" /></footer>
    </section>
  </div>
</template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from "vue";
defineProps<{ title: string; subtitle?: string; panelClass?: string; settings?: boolean; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null), titleId = useId();
const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
onMounted(() => panel.value?.focus());
onBeforeUnmount(() => { if (previousFocus?.isConnected) previousFocus.focus(); });
function keydown(event: KeyboardEvent) {
  if (event.key === "Escape") { event.stopPropagation(); emit('close'); return; }
  if (event.key !== "Tab" || !panel.value) return;
  const focusable = [...panel.value.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], summary, [tabindex="0"]')]
    .filter(element => !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0);
  const first = focusable[0], last = focusable.at(-1);
  if (!first || !last) { event.preventDefault(); return; }
  if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.value)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.value)) { event.preventDefault(); first.focus(); }
}
</script>
