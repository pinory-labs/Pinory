<template>
  <main class="game-shell" :class="{ immersive }" :style="safeStyle" :data-phase="phase" :data-paused="paused" :data-connected="connected">
    <section class="game-info">
      <header class="game-heading">
        <div class="game-emblem" aria-hidden="true"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="9"/><ellipse cx="20" cy="20" rx="18" ry="6" transform="rotate(-35 20 20)"/><circle cx="32" cy="9" r="2"/></svg></div>
        <div><p class="eyebrow">PINORY ARCADE</p><h1>星环弹球</h1></div>
      </header>
      <div class="game-stats" aria-label="游戏进度">
        <div class="stat-score"><span>得分</span><strong data-testid="score">{{ score.toString().padStart(4, '0') }}</strong></div>
        <div><span>关卡</span><strong data-testid="level">{{ level }}<small> / 5</small></strong></div>
        <div><span>机会</span><strong class="game-lives" :aria-label="`剩余 ${lives} 次机会`"><i v-for="i in 3" :key="i" :class="{ empty: i > lives }"></i></strong></div>
      </div>
      <div class="game-guide"><span class="guide-line"></span><p>接住星光，击碎星环。<br/>五个关卡，三次机会。</p></div>
      <div class="game-actions">
        <button type="button" class="quiet-button" :disabled="!connected || hostPaused || phase !== 'playing'" @click="togglePause">{{ paused ? '继续' : '暂停' }}</button>
        <button type="button" class="quiet-button" :disabled="!connected || hostPaused" @click="askRestart">重开</button>
        <button v-if="mobile && !immersive" type="button" class="quiet-button" :disabled="!connected || hostPaused" @click="enterImmersive">全屏</button>
      </div>
      <p class="game-best">本次最高 <b>{{ best.toString().padStart(4, '0') }}</b></p>
    </section>
    <section ref="arena" class="game-arena" aria-label="弹球场地">
      <canvas ref="canvas" aria-label="弹球游戏，拖动挡板或使用左右方向键" tabindex="0"
        @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerEnd" @pointercancel="pointerEnd" />
      <div class="arena-label" aria-hidden="true"><span>SECTOR {{ level.toString().padStart(2, '0') }}</span><span>{{ remaining }} / {{ totalBricks }}</span></div>
      <div v-if="showOverlay" class="game-overlay">
        <div v-if="restartConfirm" class="game-card" role="dialog" aria-modal="true" aria-labelledby="restart-title">
          <p class="eyebrow">NEW ORBIT</p><h2 id="restart-title">重新开始？</h2><p>这一局的进度会清空。</p>
          <button class="primary-button" type="button" @click="restart">重新开始</button>
          <button class="text-button" type="button" @click="cancelRestart">继续这一局</button>
        </div>
        <div v-else class="game-card">
          <p class="eyebrow">{{ overlayTag }}</p><h2>{{ overlayTitle }}</h2><p>{{ overlayText }}</p>
          <button class="primary-button" type="button" :disabled="!connected || hostPaused" @click="play">{{ playLabel }}</button>
          <p v-if="phase === 'ready' && score === 0" class="game-footnote">返回工作区保留进度<br/>关闭或重新载入会重新开始</p>
        </div>
      </div>
    </section>
    <footer class="game-footer"><span><span class="touch-hint">在场地内左右拖动</span><span class="keyboard-hint">鼠标移动 / ← → 移动 · 空格发球 · P 暂停</span></span><span class="status-dot" :class="{ stopped: paused || phase !== 'playing' }"></span></footer>
    <p v-if="error" class="game-error" role="alert">{{ error }}</p>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { createAppClient, type AppHostContext, type AppRuntimeLifecycleEvent } from "../../../extension-runtime/app-client";
import { Starbreaker, WORLD_WIDTH, type GamePhase } from "./engine";
import { GameRenderer } from "./renderer";

const game = new Starbreaker(), renderer = new GameRenderer(game);
const arena = ref<HTMLElement>(), canvas = ref<HTMLCanvasElement>();
const connected = ref(false), immersive = ref(false), mobile = ref(false), hostPaused = ref(true), manualPaused = ref(false);
const pauseReason = ref(""), restartConfirm = ref(false), error = ref("");
const phase = ref<GamePhase>("ready"), score = ref(0), best = ref(0), level = ref(1), lives = ref(3), remaining = ref(28), totalBricks = ref(28);
const safeStyle = ref<Record<string, string>>({});
const paused = computed(() => hostPaused.value || manualPaused.value || restartConfirm.value);
const showOverlay = computed(() => !connected.value || paused.value || phase.value !== "playing");
const overlayTag = computed(() => phase.value === "won" ? "MISSION COMPLETE" : phase.value === "cleared" ? "ORBIT CLEARED" : "READY FOR ORBIT");
const overlayTitle = computed(() => !connected.value ? "正在连接…" : hostPaused.value ? "游戏已暂停" : manualPaused.value ? "休息一下" : ({ ready: score.value ? "再来一球" : "出发，接住星光", playing: "休息一下", cleared: "星环已击碎", over: "这一局结束了", won: "五关全部完成！" })[phase.value]);
const overlayText = computed(() => hostPaused.value ? pauseReason.value || "回到游戏后继续。" : manualPaused.value ? "进度已保留，准备好了再继续。" : ({ ready: "移动挡板接住弹球，清空所有星块。", playing: "进度已保留。", cleared: "奖励一次机会，前往下一个星环。", over: `获得 ${score.value} 分，再试一次？`, won: `获得 ${score.value} 分，来挑战更高纪录吧。` })[phase.value]);
const playLabel = computed(() => !connected.value ? "连接中" : hostPaused.value ? "已暂停" : manualPaused.value ? "继续游戏" : phase.value === "cleared" ? "下一关" : phase.value === "over" || phase.value === "won" ? "再玩一次" : score.value ? "发球" : "开始游戏");
let animation = 0, observer: ResizeObserver | undefined, lastTime = 0, dirty = false, pointer: number | undefined;
let drawWidth = 0, drawHeight = 0, drawScale = 1, dpr = 1;
const keys = new Set<string>();

function syncStats() {
  const s = game.state;
  phase.value = s.phase; score.value = s.score; best.value = s.best; level.value = s.level; lives.value = s.lives;
  remaining.value = s.bricks.filter(b => b.alive).length; totalBricks.value = s.bricks.length;
  const nextDirty = s.phase === "playing" || s.score > 0 || s.lives < 3;
  if (connected.value && dirty !== nextDirty) {
    dirty = nextDirty;
    void client.dirty(dirty).catch(reportError);
  }
}
function reportError(caught: unknown) { error.value = caught instanceof Error ? caught.message : String(caught); }
function setHostPause(value: boolean, reason = "") {
  // Returning from another tab or host panel requires a deliberate tap to resume.
  if (value && !hostPaused.value && game.state.phase === "playing") manualPaused.value = true;
  hostPaused.value = value; pauseReason.value = reason;
  if (value) { keys.clear(); pointer = undefined; }
  lastTime = 0;
  draw();
}
function hostContext(context: AppHostContext) {
  immersive.value = context.presentation === "mobile-immersive";
  mobile.value = client.app.getHostContext()?.platform === "mobile";
  // Measurements are local to the iframe, including when it returns to the workspace.
  const layout = context.viewport, area = layout?.safeArea;
  safeStyle.value = {
    ...Object.fromEntries(["top", "right", "bottom", "left"].map(side => [`--game-safe-${side}`, `${Math.max(0, area?.[side as keyof typeof area] ?? 0)}px`])),
    "--game-content-top": `${Math.max(0, layout?.usableRect.y ?? 0)}px`,
    "--game-heading-right": `${layout?.capsule ? Math.max(0, layout.width - layout.capsule.x - (area?.right ?? 0)) : 0}px`,
  };
  const inactive = context.active === false || context.visible === false || context.obscured === true || context.runtime?.state === "paused" || context.runtime?.state === "failed";
  setHostPause(inactive, context.runtime?.state === "failed" ? "应用连接中断，重新载入后再试。" : "切换页面或打开菜单时会暂停。" );
}
function lifecycle(event: AppRuntimeLifecycleEvent) {
  if (event.type === "pause") setHostPause(true, "切换页面或打开菜单时会暂停。");
  else if (event.type === "resume" || event.type === "ready") setHostPause(!event.context.active || !event.context.visible || event.context.obscured === true);
  else if (event.type === "visibilitychange" && !event.visible) setHostPause(true, "回到游戏后继续。");
  else if (event.type === "error") { setHostPause(true, "应用连接中断，重新载入后再试。"); reportError(event.error); }
  else if (event.type === "closed" || event.type === "closeRequested") setHostPause(true);
}
const client = createAppClient({ name: "pinory-starbreaker", uiTools: false,
  init(context) { connected.value = true; hostContext(context); syncStats(); }, changed: hostContext, lifecycle
});
void client.ready.catch(reportError);

function play() {
  if (!connected.value || hostPaused.value || restartConfirm.value) return;
  manualPaused.value = false; lastTime = 0;
  if (game.state.phase === "over" || game.state.phase === "won") { renderer.reset(); game.restart(); }
  if (game.state.phase === "cleared") { renderer.reset(); game.nextLevel(); }
  game.launch(); syncStats(); draw(); canvas.value?.focus({ preventScroll: true }); schedule();
}
function togglePause() {
  if (!connected.value || hostPaused.value || game.state.phase !== "playing" || restartConfirm.value) return;
  manualPaused.value = !manualPaused.value; keys.clear(); lastTime = 0; draw(); schedule();
}
function askRestart() {
  if (hostPaused.value || !connected.value) return;
  if (dirty) restartConfirm.value = true; else restart();
  keys.clear(); draw();
}
function restart() {
  renderer.reset(); game.restart(); restartConfirm.value = false; manualPaused.value = false;
  syncStats(); lastTime = 0; draw();
}
function cancelRestart() { restartConfirm.value = false; lastTime = 0; schedule(); }
async function enterImmersive() { try { await client.requestDisplayMode("fullscreen"); } catch (caught) { reportError(caught); } }
function position(event: PointerEvent) {
  if (!canvas.value || paused.value) return;
  const bounds = canvas.value.getBoundingClientRect();
  game.moveTo((event.clientX - bounds.left - (drawWidth - WORLD_WIDTH * drawScale) / 2) / drawScale);
  draw();
}
function pointerDown(event: PointerEvent) {
  if (paused.value || !connected.value || !event.isPrimary || event.button !== 0) return;
  pointer = event.pointerId; canvas.value?.setPointerCapture(event.pointerId); canvas.value?.focus({ preventScroll: true }); position(event);
}
function pointerMove(event: PointerEvent) { if (event.pointerType === "mouse" || event.pointerId === pointer) position(event); }
function pointerEnd(event: PointerEvent) { if (pointer === event.pointerId) pointer = undefined; }
function keyDown(event: KeyboardEvent) {
  if ((event.target as HTMLElement)?.tagName === "BUTTON" || event.ctrlKey || event.altKey || event.metaKey) return;
  if (["ArrowLeft", "ArrowRight", "a", "d"].includes(event.key)) { event.preventDefault(); if (!paused.value) keys.add(event.key); }
  else if (!event.repeat && (event.code === "Space" || event.key === "p" || event.key === "P")) {
    event.preventDefault();
    if (event.code === "Space" && (game.state.phase !== "playing" || manualPaused.value)) play(); else togglePause();
  }
  else if (event.key === "Escape") { if (restartConfirm.value) cancelRestart(); else if (!manualPaused.value) togglePause(); }
}
function resize() {
  if (!canvas.value || !arena.value) return;
  const bounds = arena.value.getBoundingClientRect(); drawWidth = bounds.width; drawHeight = bounds.height;
  if (drawWidth <= 0 || drawHeight <= 0) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.value.width = Math.round(drawWidth * dpr); canvas.value.height = Math.round(drawHeight * dpr);
  game.resize(WORLD_WIDTH * drawHeight / drawWidth); drawScale = Math.min(drawWidth / WORLD_WIDTH, drawHeight / game.state.height); draw();
}
function draw(dt = 0) {
  const ctx = canvas.value?.getContext("2d"); if (!ctx || !drawWidth || !drawHeight) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); renderer.draw(ctx, drawWidth, drawHeight, dt);
}
function schedule() {
  if (!animation && !paused.value && game.state.phase === "playing") animation = requestAnimationFrame(tick);
}
function tick(time: number) {
  animation = 0;
  if (paused.value || game.state.phase !== "playing") { lastTime = 0; return; }
  const dt = lastTime ? Math.min((time - lastTime) / 1000, 0.05) : 0; lastTime = time;
  const direction = Number(keys.has("ArrowRight") || keys.has("d")) - Number(keys.has("ArrowLeft") || keys.has("a"));
  if (direction) game.moveBy(direction * 570 * dt);
  game.advance(dt); syncStats(); draw(dt); schedule();
}
function keyUp(event: KeyboardEvent) { keys.delete(event.key); }
function onBlur() { keys.clear(); if (game.state.phase === "playing") { manualPaused.value = true; lastTime = 0; } }
onMounted(() => {
  observer = new ResizeObserver(resize); observer.observe(arena.value!); resize();
  window.addEventListener("keydown", keyDown); window.addEventListener("keyup", keyUp); window.addEventListener("blur", onBlur);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(animation); observer?.disconnect(); client.dispose();
  window.removeEventListener("keydown", keyDown); window.removeEventListener("keyup", keyUp); window.removeEventListener("blur", onBlur);
});
</script>
