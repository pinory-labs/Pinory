<template>
  <p class="message-text"><template v-for="(part, index) in parts" :key="index"><a v-if="part.href" :href="external(part.href) ? part.href : '#'" :target="external(part.href) ? '_blank' : undefined" rel="noopener noreferrer" class="message-file-link" @click="click($event, part.href)">{{ part.text }}</a><template v-else>{{ part.text }}</template></template></p>
</template>
<script setup lang="ts">
import { computed } from "vue";
import { textFileLinks } from "../../../resources/extension-runtime/file-links";
const props = defineProps<{ text: string }>();
const emit = defineEmits<{ file: [href: string] }>();
const parts = computed(() => textFileLinks(props.text));
const external = (href: string) => /^(?:https?:|mailto:|tel:)/i.test(href);
function click(event: MouseEvent, href: string) { if (!external(href)) { event.preventDefault(); emit("file", href); } }
</script>
