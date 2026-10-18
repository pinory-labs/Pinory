<template>
<div class="right-panel-preview file-preview-panel">
              <div class="right-panel-preview-head">
                <span class="preview-title">
                  <strong>{{ preview.name }}</strong>
                  <em>{{ preview.path }}</em>
                </span>
                <span class="preview-meta">{{ meta }}</span>
                <div class="preview-actions" role="group" aria-label="文件预览操作">
                <button class="preview-action" type="button" title="分享文件" aria-label="分享文件"
                  :disabled="sharing || saving || (editing && draft !== (preview.content ?? ''))" @click="emit('share')">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="18" cy="5" r="3"></circle>
                    <circle cx="6" cy="12" r="3"></circle>
                    <circle cx="18" cy="19" r="3"></circle>
                    <path d="m8.6 13.5 6.8 4m0-11-6.8 4"></path>
                  </svg>
                </button>
                <a class="preview-action" :href="downloadUrl" :download="preview.name" title="下载文件">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                    <path d="M7 10l5 5 5-5"></path>
                    <path d="M12 15V3"></path>
                  </svg>
                </a>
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
                  <button v-if="editing" type="button" title="取消编辑" :disabled="saving" @click="emit('cancel')">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M18 6 6 18"></path>
                      <path d="m6 6 12 12"></path>
                    </svg>
                  </button>
                </template>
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
              <div class="right-panel-preview-content">
                <textarea
                  v-if="editing"
                  :value="draft" @input="emit('update:draft', ($event.target as HTMLTextAreaElement).value)"
                  class="preview-editor"
                  :class="{ nowrap: !wrap }"
                  spellcheck="false"
                ></textarea>
                <div v-else-if="isMarkdown && mode === 'preview'" class="markdown-preview" v-html="markdown.render(preview.content ?? '')"></div>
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
import { computed } from "vue";
import MarkdownIt from "markdown-it";
import type { FilePreview } from "./types";
import { fileImagePreviewMaxBytes, fileImagePreviewMaxPixels, fileImagePreviewMaxSide } from "../shared/file-preview-policy";
const props = withDefaults(defineProps<{ preview: FilePreview; draft: string; editing: boolean; saving: boolean; sharing?: boolean; mode: "preview" | "source"; wrap: boolean; sourceUrl: string; downloadUrl: string; active?: boolean }>(), { active: true });
const emit = defineEmits<{ "update:draft": [value: string]; "update:mode": [value: "preview" | "source"]; "update:wrap": [value: boolean]; edit: []; save: []; cancel: []; close: []; image: []; share: [] }>();
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
const isMarkdown = computed(() => props.preview.kind === "text" && props.preview.language === "markdown");
const isHtml = computed(() => props.preview.kind === "text" && props.preview.language === "html");
const canEdit = computed(() => props.preview.kind === "text" && !props.preview.truncated);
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
