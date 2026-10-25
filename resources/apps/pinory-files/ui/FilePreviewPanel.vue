<template>
<div class="right-panel-preview file-preview-panel">
              <div class="right-panel-preview-head">
                <span class="preview-title">
                  <strong>{{ preview.name }}</strong>
                  <em>{{ preview.path }}</em>
                </span>
                <span class="preview-meta">{{ meta }}</span>
                <div class="preview-actions" role="group" aria-label="文件预览操作">
                <details ref="moreMenu" class="preview-more" @keydown.esc.stop.prevent="closeMenu(true)"><summary aria-label="更多文件操作" title="更多文件操作"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg></summary><div aria-label="文件操作" @click="menuAction">
                  <button type="button" :disabled="saving || (editing && draft !== (preview.content ?? ''))" @click="emit('openWith')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5" /></svg><span>打开方式</span></button>
                  <button v-if="canEdit" type="button" :disabled="saving" @click="emit('saveAs')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2ZM7 3v6h10V3M7 21v-8h10v8" /></svg><span>另存为</span></button>
                  <button type="button" :disabled="saving" @click="emit('shareOriginal')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 15 6-6M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" /></svg><span>在项目间共享原件</span></button>
                  <button type="button" :disabled="sharing || saving || (editing && draft !== (preview.content ?? ''))" @click="emit('share')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-4 4 4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></svg><span>发送副本</span></button>
                  <a :href="downloadUrl" :download="preview.name"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4" /></svg><span>下载文件</span></a>
                </div></details>
                <template v-if="canEdit">
                  <button v-if="!editing" type="button" title="编辑文本" @click="emit('edit')">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 20h9"></path>
                      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                    </svg>
                  </button>
                  <button v-else type="button" title="保存" :disabled="saving" @click="emit('save')">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5"></path>
                    </svg>
                  </button>
                </template>
                <button v-if="editing" type="button" title="取消编辑" :disabled="saving" @click="emit('cancel')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg></button>
                <button v-if="preview.kind === 'text' && !isMarkdown && !isHtml" type="button" :title="wrap ? '关闭自动换行' : '开启自动换行'" @click="emit('update:wrap', !wrap)">
                  <span>{{ wrap ? '换行' : '不换行' }}</span>
                </button>
                <button
                  v-if="isMarkdown || isHtml || preview.kind === 'docx'"
                  class="preview-mode-toggle"
                  type="button"
                  :title="mode === 'preview' ? '查看源码' : '查看预览'"
                  :aria-label="mode === 'preview' ? '查看源码' : '查看预览'"
                  @click="emit('update:mode', mode === 'preview' ? 'source' : 'preview')"
                >
                  <svg v-if="mode === 'preview'" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m16 18 6-6-6-6"></path>
                    <path d="m8 6-6 6 6 6"></path>
                  </svg>
                  <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"></path>
                    <circle cx="12" cy="12" r="3"></circle>
                  </svg>
                  <span>{{ mode === 'preview' ? '源码' : '预览' }}</span>
                </button>
                <button type="button" title="关闭预览" @click="emit('close')">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M18 6 6 18"></path>
                    <path d="m6 6 12 12"></path>
                  </svg>
                </button>
                </div>
              </div>
              <div ref="previewContent" class="right-panel-preview-content">
                <textarea
                  v-if="editing"
                  :value="draft" @input="emit('update:draft', ($event.target as HTMLTextAreaElement).value)"
                  class="preview-editor"
                  :class="{ nowrap: !wrap }"
                  spellcheck="false"
                ></textarea>
                <div v-else-if="isMarkdown && mode === 'preview'" class="markdown-preview" @click="clickMarkdown" v-html="markdownHtml"></div>
                <iframe v-else-if="isHtml && mode === 'preview' && active" :srcdoc="preview.content" sandbox="allow-scripts" :title="preview.name"></iframe>
                <div v-else-if="preview.kind === 'docx' && mode === 'preview'" class="docx-preview" v-html="preview.content || preview.message"></div>
                <pre v-else-if="preview.kind === 'text'" :class="{ nowrap: !wrap }">{{ preview.content }}</pre>
                <pre v-else-if="preview.kind === 'docx'">{{ preview.content || preview.message }}</pre>
                <div v-else-if="preview.kind === 'image' && previewTooLarge" class="preview-large-file">
                  <strong>这张图片暂不直接预览</strong>
                  <span>{{ preview.message || '为避免占用过多内存，请下载后查看。' }}</span>
                  <a :href="downloadUrl" :download="preview.name">下载图片</a>
                </div>
                <button v-else-if="preview.kind === 'image' && active" class="preview-image-button" type="button" title="查看大图" @click="emit('image')">
                  <img :src="sourceUrl" :alt="preview.name" loading="lazy" decoding="async" />
                </button>
                <video v-else-if="preview.kind === 'video' && active" controls :src="sourceUrl" preload="metadata"></video>
                <audio v-else-if="preview.kind === 'audio' && active" controls :src="sourceUrl" preload="metadata"></audio>
                <iframe v-else-if="preview.kind === 'pdf' && active" :src="sourceUrl" :title="preview.name"></iframe>
                <div v-else class="right-panel-empty inline">
                  <strong>{{ preview.name }}</strong>
                  <span>{{ preview.message || '暂不支持预览这个文件类型。' }}</span>
                </div>
              </div>
            </div>
</template>
<script setup lang="ts">
import { computed, nextTick, ref, watch, onMounted, onBeforeUnmount } from "vue";
import { renderFileMarkdown } from "../../../extension-runtime/file-markdown";
import { resolveFileLink } from "../../../extension-runtime/file-links";
import { fileUrl } from "./client";
import type { FilePreview } from "./types";
const moreMenu=ref<HTMLDetailsElement>();
function closeMenu(focus=false){if(!moreMenu.value?.open)return;moreMenu.value.open=false;if(focus)moreMenu.value.querySelector<HTMLElement>('summary')?.focus();}
function menuAction(event:MouseEvent){const action=(event.target as Element).closest('button,a');if(action&&!action.matches(':disabled'))closeMenu();}
function outsideMenu(event:PointerEvent){if(event.target instanceof Node&&!moreMenu.value?.contains(event.target))closeMenu();}
onMounted(()=>document.addEventListener('pointerdown',outsideMenu));
onBeforeUnmount(()=>document.removeEventListener('pointerdown',outsideMenu));
import { fileImagePreviewMaxBytes, fileImagePreviewMaxPixels, fileImagePreviewMaxSide } from "../shared/file-preview-policy";
const props = withDefaults(defineProps<{ preview: FilePreview; projectPath: string; location?: { fragment?: string; line?: number }; draft: string; editing: boolean; saving: boolean; sharing?: boolean; mode: "preview" | "source"; wrap: boolean; sourceUrl: string; downloadUrl: string; active?: boolean }>(), { active: true });
const emit = defineEmits<{ "update:draft": [value: string]; "update:mode": [value: "preview" | "source"]; "update:wrap": [value: boolean]; edit: []; save: []; saveAs: []; openWith: []; shareOriginal: []; cancel: []; close: []; image: []; share: []; link: [href: string] }>();
const markdownHtml = computed(() => renderFileMarkdown(props.preview.content ?? "", { projectPath: props.projectPath, documentPath: props.preview.path,
  fileUrl: path => fileUrl("download", { path, inline: "1" }) }));
const previewContent = ref<HTMLElement>();
watch(() => [props.preview.path, props.location, props.mode, props.editing], async () => {
  await nextTick();
  const container = previewContent.value;
  if (!container || props.editing) return;
  if (props.location?.fragment && !props.location.line) {
    [...container.querySelectorAll<HTMLElement>("[id]")].find(item => item.id === props.location?.fragment)?.scrollIntoView({ block: "start" });
  } else if (props.location?.line && props.mode === "source") {
    const text = container.querySelector("pre")?.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) return;
    const content = text.textContent ?? "";
    let offset = 0, line = 1;
    for (const match of content.matchAll(/\r?\n/g)) { if (line++ >= props.location.line) break; offset = match.index! + match[0].length; }
    const range = document.createRange(); range.setStart(text, offset); range.setEnd(text, Math.min(offset + 1, content.length));
    container.scrollTop += range.getBoundingClientRect().top - container.getBoundingClientRect().top - 8;
  }
}, { immediate: true, flush: "post" });
function clickMarkdown(event: MouseEvent) {
  const anchor = (event.target as Element)?.closest<HTMLAnchorElement>("a[data-file-link]");
  if (!anchor) return;
  event.preventDefault();
  const href = anchor.dataset.fileLink!, link = resolveFileLink(href, props.projectPath, props.preview.path);
  if (link.kind === "anchor") {
    const container = event.currentTarget as HTMLElement;
    [...container.querySelectorAll<HTMLElement>("[id]")].find(item => item.id === link.fragment)?.scrollIntoView({ block: "start" });
  } else emit("link", href);
}
const isMarkdown = computed(() => props.preview.kind === "text" && props.preview.language === "markdown");
const isHtml = computed(() => props.preview.kind === "text" && props.preview.language === "html");
const canEdit = computed(() => props.preview.kind === "text" && !props.preview.truncated && props.preview.canWrite !== false);
const previewTooLarge = computed(() => {
  const { preview } = props;
  return preview.kind === "image" && (preview.imagePreviewBlocked || preview.size > fileImagePreviewMaxBytes
    || !preview.width || !preview.height || preview.width * preview.height > fileImagePreviewMaxPixels
    || Math.max(preview.width, preview.height) > fileImagePreviewMaxSide);
});
const meta = computed(() => {
  const { preview } = props;
  const size = preview.size < 1024 ? `${preview.size} B` : preview.size < 1024 * 1024 ? `${Math.round(preview.size / 1024)} KB` : `${(preview.size / 1024 / 1024).toFixed(1)} MB`;
  return [preview.kind === "image" && preview.width && preview.height ? `${preview.width} × ${preview.height}` : preview.language,
    preview.kind === "text" ? `${(preview.content ?? "").split(/\r?\n/).length} 行` : "", size, preview.truncated ? "已截断" : ""].filter(Boolean).join(" · ");
});
</script>
<style scoped>
.preview-more{position:relative}.preview-more summary{cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border-radius:6px;color:var(--ui-text-muted)}.preview-more summary:hover,.preview-more[open] summary{background:var(--ui-hover);color:var(--ui-text)}.preview-more summary::-webkit-details-marker{display:none}.preview-more svg{width:16px;height:16px;flex:0 0 16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}.preview-more>div{position:absolute;right:0;top:calc(100% + 6px);z-index:15;min-width:204px;display:grid;gap:2px;padding:5px;border:1px solid var(--ui-border);border-radius:10px;background:var(--ui-surface);box-shadow:0 8px 28px #0002}.preview-more>div button,.preview-more>div a{display:flex;align-items:center;justify-content:flex-start;gap:10px;box-sizing:border-box;width:100%;height:auto;min-height:36px;margin:0;border:0;font:inherit;font-size:13px;line-height:20px;text-align:left;white-space:nowrap;padding:8px 10px;color:var(--ui-text);background:transparent;text-decoration:none;border-radius:6px}.preview-more>div button:hover:not(:disabled),.preview-more>div a:hover{background:var(--ui-hover)}.preview-more>div button:disabled{opacity:.45;cursor:default}.preview-more summary:focus-visible,.preview-more>div :focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px}.right-panel-preview-head{min-width:0}.preview-title{min-width:0}.preview-title em{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}@media(max-width:600px){.preview-meta{display:none}.preview-title em{max-width:200px}.preview-actions{gap:2px;flex-wrap:nowrap}}
</style>
<style scoped>
@container file-preview (max-width: 520px) { .preview-more>div { left: 0; right: auto; max-width: calc(100cqw - 20px); } }
</style>
