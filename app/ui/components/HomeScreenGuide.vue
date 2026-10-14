<template>
  <button type="button" @click="showGuide">添加到主屏幕</button>
  <Teleport to="body">
    <DialogFrame v-if="open" class="home-screen-guide-backdrop" title="添加到主屏幕" subtitle="Pinory｜元栖" panel-class="home-screen-guide" @close="open = false">
      <div class="home-screen-guide-heading">
        <img src="/icons/apple-touch-icon.png" width="56" height="56" alt="" />
        <div><strong>{{ installed ? '已从主屏幕打开' : '点图标即可打开' }}</strong><p>无需开发者账号，也无需安装签名包。</p></div>
      </div>
      <template v-if="!installed && platform === 'ios'">
        <p>在 iPhone 或 iPad 上，只需添加一次：</p>
        <ol>
          <li>用 <strong>Safari</strong> 打开下面的地址。</li>
          <li>点击<strong>分享</strong>按钮，再选择<strong>添加到主屏幕</strong>。若没有看到，向下滚动操作列表。</li>
          <li>若出现以 Web App 打开的选项，请保持开启，再点击<strong>添加</strong>。</li>
        </ol>
        <code class="home-screen-address">{{ address }}</code>
        <p>以后点击主屏幕上的 Pinory 图标，就能在独立窗口中使用。</p>
      </template>
      <template v-else-if="!installed && platform === 'android'">
        <p>在 Android 手机上，只需用 Chrome 添加一次：</p>
        <ol>
          <li>用 <strong>Chrome</strong> 打开下面的地址。</li>
          <li>点击右上角<strong>⋮</strong>菜单，选择<strong>添加到主屏幕</strong>或<strong>安装应用</strong>。</li>
          <li>确认安装，回到主屏幕后点击 Pinory 图标即可在独立窗口中使用。</li>
        </ol>
        <code class="home-screen-address">{{ address }}</code>
      </template>
      <template v-else-if="!installed">
        <p>在手机或平板上，只需添加一次：</p>
        <ol>
          <li>用设备上的浏览器打开下面的地址。</li>
          <li>在浏览器菜单中选择<strong>添加到主屏幕</strong>或<strong>安装应用</strong>。</li>
          <li>确认后从主屏幕点击 Pinory 图标。</li>
        </ol>
        <code class="home-screen-address">{{ address }}</code>
      </template>
      <p>使用时需要能连接运行 Pinory 的电脑或 NAS。首次从主屏幕打开时，可能需要重新登录；后续会按当前登录设置保留登录状态。</p>
      <template #footer><button class="primary" type="button" @click="open = false">知道了</button></template>
    </DialogFrame>
  </Teleport>
</template>

<script setup lang="ts">
import { ref } from "vue";
import DialogFrame from "./DialogFrame.vue";

const emit = defineEmits<{ open: [] }>();
const open = ref(false);
const installed = ref(false);
const platform = ref<"ios" | "android" | "other">("other");
const address = `${window.location.origin}/`;

function showGuide() {
  const userAgent = navigator.userAgent || "";
  platform.value = /android/i.test(userAgent)
    ? "android"
    : /iPad|iPhone|iPod/i.test(userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
      ? "ios"
      : "other";
  installed.value = (navigator as Navigator & { standalone?: boolean }).standalone === true
    || (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches);
  open.value = true;
  emit("open");
}
</script>

<style scoped>
.home-screen-guide-backdrop { z-index: 110; }
.home-screen-guide-heading { display: flex; align-items: center; gap: 14px; }
.home-screen-guide-heading img { flex: 0 0 auto; border-radius: var(--ui-radius-panel); }
.home-screen-guide-heading strong { font-size: 17px; }
p, ol { margin: 0; color: var(--ui-text-muted); line-height: 1.7; }
ol { padding-left: 22px; }
li + li { margin-top: 8px; }
li strong { color: var(--ui-text); }
.home-screen-address { display: block; padding: 10px 12px; color: var(--ui-text); background: var(--ui-surface-soft); border-radius: var(--ui-radius-control); overflow-wrap: anywhere; user-select: all; }
</style>
