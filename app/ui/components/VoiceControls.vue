<template>
  <div class="voice-controls" role="group" aria-label="语音输入和语音对话">
    <button
      class="composer-icon-button voice-control-button"
      :class="{ recording: isRecording, busy: isTranscribing }"
      type="button"
      :disabled="isAcquiringMicrophone || isTranscribing || isVoiceMode || isStreaming || !projectId"
      :aria-label="isRecording ? '结束录音并转写' : '开始语音输入'"
      :title="!projectId ? '先选择项目' : !speechInputAvailable ? '配置语音转文字模型' : isRecording ? '结束录音并转写' : '语音输入，转写后可编辑'"
      @click="onManualRecordClick"
    >
      <svg v-if="!isRecording" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="9" y="3" width="6" height="12" rx="3"></rect>
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"></path>
      </svg>
      <svg v-else viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6" y="6" width="12" height="12" rx="2"></rect>
      </svg>
      <span v-if="isRecording">结束</span>
    </button>
    <button
      class="composer-tool-button voice-mode-button"
      :class="{ enabled: isVoiceMode }"
      type="button"
      :disabled="!isVoiceMode && (isAcquiringMicrophone || isRecording || isTranscribing || isStreaming || !projectId || !canAutoSend)"
      :aria-pressed="isVoiceMode"
      :title="voiceModeTitle"
      @click="toggleVoiceMode"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 10v4M7 6v12M11 3v18M15 7v10M19 10v4M22 11v2"></path>
      </svg>
      <span>{{ isVoiceMode ? '结束对话' : '语音对话' }}</span>
    </button>
    <span
      v-if="statusText"
      class="voice-status"
      :class="{ error: statusKind === 'error', active: isVoiceMode || isRecording }"
      :title="statusText"
      role="status"
      aria-live="polite"
    >{{ displayStatus }}</span>
    <div v-if="speechAudioUrl" class="voice-audio-player">
      <audio ref="speechPlayerElement" :src="speechAudioUrl" controls preload="auto" aria-label="语音播放控制"></audio>
      <button type="button" aria-label="关闭语音播放器" title="关闭语音播放器" @click="stopSpeech">×</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { splitSpeechText } from "../app/speech-text";

type TranscriptMode = "draft" | "send";
type CapabilityKind = "speechToText" | "textToSpeech";

const props = defineProps<{
  projectId: string;
  sessionId: string;
  speechInputAvailable: boolean;
  speechOutputAvailable: boolean;
  canAutoSend: boolean;
  isStreaming: boolean;
  latestReplyId: string;
  latestReplyText: string;
}>();
const emit = defineEmits<{
  transcript: [text: string, mode: TranscriptMode];
  configure: [kind: CapabilityKind];
}>();

const isRecording = ref(false);
const isTranscribing = ref(false);
const isAcquiringMicrophone = ref(false);
const isVoiceMode = ref(false);
const recordingSeconds = ref(0);
const statusText = ref("");
const statusKind = ref<"info" | "error">("info");
const activeSpeechKey = ref("");
const speechAudioUrl = ref("");
const speechPlayerElement = ref<HTMLAudioElement | null>(null);
const displayStatus = computed(() => isRecording.value
  ? `${statusText.value || "正在录音"} · ${recordingSeconds.value} 秒`
  : statusText.value);

const voiceModeTitle = computed(() => {
  if (isVoiceMode.value) return "结束连续语音对话";
  if (!props.speechInputAvailable) return "请先配置语音转文字模型";
  if (!props.speechOutputAvailable) return "请先配置文字转语音模型";
  if (!props.canAutoSend) return "请先发送或清空草稿、附件和已选能力";
  return "开启连续语音；识别内容会直接发送并朗读回复";
});

let mediaStream: MediaStream | null = null;
let mediaRecorder: MediaRecorder | null = null;
let audioContext: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let vadTimer: number | null = null;
let durationTimer: number | null = null;
let recordingStartedAt = 0;
let speechStartedAt = 0;
let lastVoiceAt = 0;
let detectedVoiceFrames = 0;
let recordingPurpose: TranscriptMode = "draft";
let recordingChunks: Blob[] = [];
let discardRecording = false;
let transcriptionController: AbortController | null = null;
let voiceGeneration = 0;
let waitingForAgentStart = false;
let agentTurnActive = false;
let noAgentStartTimer: number | null = null;
let lastAutoReadId = "";
let turnReplyBaseline = "";
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl = "";
let speechController: AbortController | null = null;
let finishAudio: (() => void) | null = null;
let microphoneRequestGeneration = 0;

const maxRecordingMs = 5 * 60_000;
const idleRecordingSegmentMs = 25_000;
const endOfSpeechSilenceMs = 1250;
const minimumSpeechMs = 400;

async function onManualRecordClick() {
  if (isRecording.value) {
    stopRecording(true);
    return;
  }
  if (!props.speechInputAvailable) {
    emit("configure", "speechToText");
    return;
  }
  if (!props.projectId || isAcquiringMicrophone.value || isTranscribing.value || isVoiceMode.value || props.isStreaming) return;
  await beginManualRecording();
}

async function beginManualRecording() {
  const projectId = props.projectId;
  const sessionId = props.sessionId;
  isAcquiringMicrophone.value = true;
  try {
    if (!await openMicrophone(projectId, sessionId)) return;
    recordingPurpose = "draft";
    beginRecording();
    setStatus("正在录音，可点麦克风结束", "info");
  } catch (error) {
    setStatus(readableError(error), "error");
    stopMicrophone();
  } finally {
    isAcquiringMicrophone.value = false;
  }
}

async function toggleVoiceMode() {
  if (isVoiceMode.value) {
    stopVoiceMode();
    return;
  }
  if (!props.speechInputAvailable) {
    emit("configure", "speechToText");
    return;
  }
  if (!props.speechOutputAvailable) {
    emit("configure", "textToSpeech");
    return;
  }
  if (!props.canAutoSend || props.isStreaming || isRecording.value || isTranscribing.value || !props.projectId) return;
  if (isAcquiringMicrophone.value) return;
  const projectId = props.projectId;
  const sessionId = props.sessionId;
  isAcquiringMicrophone.value = true;
  stopSpeech();
  try {
    if (!await openMicrophone(projectId, sessionId)) return;
    const requestGeneration = microphoneRequestGeneration;
    if (typeof window.AudioContext === "undefined") throw new Error("此浏览器不支持连续语音识别");
    audioContext = new AudioContext();
    await audioContext.resume();
    if (requestGeneration !== microphoneRequestGeneration || projectId !== props.projectId || sessionId !== props.sessionId || !mediaStream) {
      stopVoiceDetection();
      stopMicrophone();
      return;
    }
    const source = audioContext.createMediaStreamSource(mediaStream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.25;
    source.connect(analyser);
    isVoiceMode.value = true;
    voiceGeneration += 1;
    waitingForAgentStart = false;
    agentTurnActive = false;
    recordingPurpose = "send";
    speechStartedAt = 0;
    beginRecording();
    setStatus("等待你说话", "info");
    startVoiceActivityDetection();
  } catch (error) {
    stopVoiceMode(readableError(error), "error");
  } finally {
    isAcquiringMicrophone.value = false;
  }
}

async function openMicrophone(projectId: string, sessionId: string): Promise<boolean> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("浏览器需要 HTTPS 或 localhost 才能使用麦克风");
  }
  const generation = ++microphoneRequestGeneration;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  });
  if (generation !== microphoneRequestGeneration || projectId !== props.projectId || sessionId !== props.sessionId || document.visibilityState === "hidden") {
    for (const track of stream.getTracks()) track.stop();
    return false;
  }
  mediaStream = stream;
  return true;
}

function beginRecording() {
  const stream = mediaStream;
  if (!stream || typeof MediaRecorder === "undefined") throw new Error("此浏览器不支持录音");
  const mimeType = preferredRecordingMimeType();
  mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  recordingChunks = [];
  discardRecording = false;
  recordingStartedAt = Date.now();
  isRecording.value = true;
  recordingSeconds.value = 0;
  mediaRecorder.addEventListener("dataavailable", event => {
    if (event.data.size > 0) recordingChunks.push(event.data);
  });
  mediaRecorder.addEventListener("error", event => {
    const error = event instanceof ErrorEvent && event.error instanceof Error ? event.error : new Error("浏览器录音失败");
    setStatus(readableError(error), "error");
    if (isVoiceMode.value) stopVoiceMode(readableError(error), "error");
    else stopRecording(false);
  }, { once: true });
  mediaRecorder.addEventListener("stop", () => {
    const recorder = mediaRecorder;
    const chunks = recordingChunks;
    const shouldDiscard = discardRecording;
    const purpose = recordingPurpose;
    const type = recorder?.mimeType || chunks.find(item => item.type)?.type || "audio/webm";
    mediaRecorder = null;
    recordingChunks = [];
    discardRecording = false;
    isRecording.value = false;
    stopRecordingTimer();
    if (purpose === "draft") stopMicrophone();
    if (shouldDiscard) {
      if (isVoiceMode.value && !waitingForAgentStart && !agentTurnActive && !isTranscribing.value) {
        resumeVoiceListening();
        setStatus("等待你说话", "info");
      }
      return;
    }
    const blob = new Blob(chunks, { type });
    void transcribeRecording(blob, purpose, voiceGeneration);
  }, { once: true });
  mediaRecorder.start(250);
  durationTimer = window.setInterval(() => {
    recordingSeconds.value = Math.floor((Date.now() - recordingStartedAt) / 1000);
    if (Date.now() - recordingStartedAt >= maxRecordingMs) stopRecording(true);
  }, 250);
}

function preferredRecordingMimeType(): string {
  if (typeof MediaRecorder.isTypeSupported !== "function") return "";
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"]
    .find(type => MediaRecorder.isTypeSupported(type)) ?? "";
}

function stopRecording(keepAudio: boolean) {
  const recorder = mediaRecorder;
  if (!recorder || recorder.state === "inactive") return;
  discardRecording = !keepAudio;
  try { recorder.stop(); } catch { discardRecording = true; }
}

function startVoiceActivityDetection() {
  if (!analyser || !isVoiceMode.value) return;
  const samples = new Uint8Array(analyser.fftSize);
  vadTimer = window.setInterval(() => {
    if (!isVoiceMode.value || !analyser || props.isStreaming || isTranscribing.value || waitingForAgentStart || agentTurnActive) return;
    if (!isRecording.value) {
      try {
        recordingPurpose = "send";
        speechStartedAt = 0;
        beginRecording();
      } catch (error) {
        stopVoiceMode(readableError(error), "error");
      }
      return;
    }
    analyser.getByteTimeDomainData(samples);
    let energy = 0;
    for (const sample of samples) {
      const amplitude = (sample - 128) / 128;
      energy += amplitude * amplitude;
    }
    const rms = Math.sqrt(energy / samples.length);
    if (!speechStartedAt) {
      if (rms > 0.022) {
        detectedVoiceFrames += 1;
        if (detectedVoiceFrames >= 2) {
          speechStartedAt = Date.now();
          lastVoiceAt = speechStartedAt;
          setStatus("正在听你说话", "info");
          detectedVoiceFrames = 0;
        }
      } else detectedVoiceFrames = 0;
      if (Date.now() - recordingStartedAt >= idleRecordingSegmentMs) stopRecording(false);
      return;
    }
    if (isRecording.value) {
      if (rms > 0.022) lastVoiceAt = Date.now();
      if (Date.now() - lastVoiceAt >= endOfSpeechSilenceMs && Date.now() - speechStartedAt >= minimumSpeechMs) {
        stopRecording(true);
      } else if (Date.now() - recordingStartedAt >= maxRecordingMs) {
        stopRecording(true);
      }
      return;
    }
  }, 100);
}

async function transcribeRecording(blob: Blob, mode: TranscriptMode, generation: number) {
  if (!blob.size || !props.projectId) {
    if (isVoiceMode.value) {
      setStatus("没有录到清楚的语音，请再说一次", "info");
      resumeVoiceListening();
    }
    return;
  }
  const projectId = props.projectId;
  const sessionId = props.sessionId;
  const controller = new AbortController();
  transcriptionController = controller;
  isTranscribing.value = true;
  setStatus(mode === "send" ? "正在识别语音" : "正在转写，可稍候编辑", "info");
  try {
    const params = new URLSearchParams({ projectId });
    const contentType = blob.type.split(";", 1)[0]?.trim() || "audio/webm";
    const response = await fetch(`/api/speech/transcribe?${params.toString()}`, {
      method: "POST",
      headers: { "Content-Type": blob.type || contentType },
      body: blob,
      signal: controller.signal
    });
    const result = await response.json().catch(() => ({})) as { text?: string; error?: string };
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    if (generation !== voiceGeneration || projectId !== props.projectId || sessionId !== props.sessionId) return;
    const text = result.text?.trim() ?? "";
    if (!text) {
      setStatus("没有识别到语音，请再试一次", "error");
      return;
    }
    if (mode === "send") {
      waitingForAgentStart = true;
      setStatus(`已识别并发送：${shortPreview(text)}`, "info");
    }
    emit("transcript", text, mode);
    if (mode === "send") {
      noAgentStartTimer = window.setTimeout(() => {
        noAgentStartTimer = null;
        if (waitingForAgentStart && isVoiceMode.value) {
          waitingForAgentStart = false;
          setStatus("没有启动回复，继续等待语音", "info");
          resumeVoiceListening();
        }
      }, 15_000);
    } else {
      setStatus("转写完成，已放入输入框供你修改", "info");
    }
  } catch (error) {
    if (!controller.signal.aborted && generation === voiceGeneration) setStatus(readableError(error), "error");
  } finally {
    if (transcriptionController === controller) transcriptionController = null;
    isTranscribing.value = false;
    if (isVoiceMode.value && mode === "send" && !waitingForAgentStart && !agentTurnActive) {
      if (statusKind.value !== "error") setStatus("等待你说话", "info");
      resumeVoiceListening();
    }
  }
}

function stopVoiceMode(message = "语音对话已结束", kind: "info" | "error" = "info") {
  if (noAgentStartTimer !== null) window.clearTimeout(noAgentStartTimer);
  noAgentStartTimer = null;
  waitingForAgentStart = false;
  agentTurnActive = false;
  voiceGeneration += 1;
  microphoneRequestGeneration += 1;
  if (transcriptionController) transcriptionController.abort();
  transcriptionController = null;
  isTranscribing.value = false;
  if (mediaRecorder && isRecording.value) stopRecording(false);
  isVoiceMode.value = false;
  stopVoiceDetection();
  stopMicrophone();
  stopSpeech();
  setStatus(message, kind);
}

function resumeVoiceListening() {
  if (!isVoiceMode.value || isRecording.value || isTranscribing.value || waitingForAgentStart || agentTurnActive || props.isStreaming) return;
  if (!props.canAutoSend) {
    stopVoiceMode("草稿或附件已变化，语音对话已结束");
    return;
  }
  try {
    recordingPurpose = "send";
    speechStartedAt = 0;
    detectedVoiceFrames = 0;
    beginRecording();
  } catch (error) {
    stopVoiceMode(readableError(error), "error");
  }
}

function stopVoiceDetection() {
  if (vadTimer !== null) window.clearInterval(vadTimer);
  vadTimer = null;
  const context = audioContext;
  audioContext = null;
  analyser = null;
  if (context && context.state !== "closed") void context.close().catch(() => undefined);
}

function stopMicrophone() {
  for (const track of mediaStream?.getTracks() ?? []) track.stop();
  mediaStream = null;
}

function stopRecordingTimer() {
  if (durationTimer !== null) window.clearInterval(durationTimer);
  durationTimer = null;
}

function setStatus(text: string, kind: "info" | "error") {
  statusText.value = text;
  statusKind.value = kind;
}

function shortPreview(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > 24 ? `${normalized.slice(0, 24)}…` : normalized;
}

function readableError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/NotAllowedError|Permission denied|Permission dismissed/i.test(message)) return "没有麦克风权限，请允许浏览器使用麦克风";
  if (/NotFoundError|DevicesNotFoundError/i.test(message)) return "没有找到可用的麦克风";
  if (/NotReadableError|TrackStartError/i.test(message)) return "麦克风正被其他应用占用";
  return message || "语音操作失败";
}

async function speak(text: string, key = ""): Promise<boolean> {
  const original = text.trim();
  const normalized = Array.from(original).slice(0, 10_000).join("");
  const wasTrimmed = normalized.length < Array.from(original).length;
  if (!normalized) return false;
  if (!props.speechOutputAvailable) {
    emit("configure", "textToSpeech");
    return false;
  }
  stopSpeech();
  const controller = new AbortController();
  speechController = controller;
  activeSpeechKey.value = key || "voice-mode";
  try {
    const chunks = splitSpeechText(normalized, 3500);
    for (let index = 0; index < chunks.length; index += 1) {
      if (controller.signal.aborted) return false;
      setStatus(chunks.length > 1 ? `正在生成语音 ${index + 1}/${chunks.length}` : "正在生成语音", "info");
      const response = await fetch("/api/speech/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: props.projectId, text: chunks[index] }),
        signal: controller.signal
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(result.error || `HTTP ${response.status}`);
      }
      const blob = await response.blob();
      if (controller.signal.aborted) return false;
      const url = URL.createObjectURL(blob);
      releaseActiveAudio();
      activeAudioUrl = url;
      await playAudio(url, controller.signal);
      if (isVoiceMode.value || index < chunks.length - 1) releaseActiveAudio();
    }
  if (activeSpeechKey.value === (key || "voice-mode")) {
      setStatus(wasTrimmed ? "回复较长，已朗读前 10,000 字" : "语音播放完成", "info");
    }
    return true;
  } catch (error) {
    if (!controller.signal.aborted) setStatus(readableError(error), "error");
    return false;
  } finally {
    if (speechController === controller) {
      speechController = null;
      if (activeSpeechKey.value === (key || "voice-mode")) activeSpeechKey.value = "";
    }
    if (isVoiceMode.value || controller.signal.aborted) releaseActiveAudio();
    else activeAudio = null;
  }
}

async function playAudio(url: string, signal: AbortSignal): Promise<void> {
  speechAudioUrl.value = url;
  await nextTick();
  if (signal.aborted) return;
  const audio = speechPlayerElement.value;
  if (!audio) throw new Error("语音播放器不可用");
  activeAudio = audio;
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
      finishAudio = null;
      if (error) reject(error);
      else resolve();
    };
    const onEnded = () => finish();
    const onError = () => finish(new Error("浏览器无法播放该音频格式"));
    const onAbort = () => finish();
    finishAudio = () => finish();
    audio.addEventListener("ended", onEnded, { once: true });
    audio.addEventListener("error", onError, { once: true });
    signal.addEventListener("abort", onAbort, { once: true });
    void audio.play().catch(error => finish(error instanceof Error && error.name === "NotAllowedError"
      ? new Error("浏览器阻止自动播放，请点回复旁的朗读按钮") : new Error(readableError(error))));
  });
}

function stopSpeech() {
  speechController?.abort();
  speechController = null;
  finishAudio?.();
  finishAudio = null;
  activeAudio?.pause();
  releaseActiveAudio();
  activeSpeechKey.value = "";
}

function releaseActiveAudio() {
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.removeAttribute("src");
    activeAudio.load();
  }
  activeAudio = null;
  speechAudioUrl.value = "";
  if (activeAudioUrl) URL.revokeObjectURL(activeAudioUrl);
  activeAudioUrl = "";
}

function onVisibilityChange() {
  if (document.visibilityState === "hidden") {
    microphoneRequestGeneration += 1;
    if (isVoiceMode.value) stopVoiceMode();
    else if (isRecording.value) stopRecording(false);
    stopSpeech();
  }
}

watch(() => props.isStreaming, async (streaming, previous) => {
  if (streaming) {
    if (noAgentStartTimer !== null) window.clearTimeout(noAgentStartTimer);
    noAgentStartTimer = null;
    waitingForAgentStart = false;
    turnReplyBaseline = props.latestReplyId;
    if (isVoiceMode.value) {
      agentTurnActive = true;
      if (isRecording.value) stopRecording(false);
      setStatus("Agent 正在回复", "info");
    } else if (isRecording.value) {
      stopRecording(false);
    }
    return;
  }
  if (!previous || !isVoiceMode.value || !agentTurnActive) return;
  let replyId = "";
  let replyText = "";
  const startedAt = Date.now();
  while (isVoiceMode.value && !props.isStreaming && Date.now() - startedAt < 4000) {
    await nextTick();
    if (props.latestReplyId && props.latestReplyId !== turnReplyBaseline && props.latestReplyText.trim()) {
      replyId = props.latestReplyId;
      replyText = props.latestReplyText.trim();
      break;
    }
    await new Promise(resolve => window.setTimeout(resolve, 120));
  }
  if (!isVoiceMode.value) return;
  if (replyText && replyId && replyId !== lastAutoReadId) {
    lastAutoReadId = replyId;
    const played = await speak(replyText, replyId);
    if (!played && statusKind.value === "error") {
      stopVoiceMode(statusText.value, "error");
      return;
    }
  }
  agentTurnActive = false;
  if (isVoiceMode.value) {
    setStatus(replyText ? "等待你说话" : "回复中没有可朗读文字，继续等待", "info");
    resumeVoiceListening();
  }
}, { flush: "post" });

watch(() => props.canAutoSend, canSend => {
  if (isVoiceMode.value && !canSend && !waitingForAgentStart && !agentTurnActive) stopVoiceMode();
});

watch(() => [props.projectId, props.sessionId] as const, (next, previous) => {
  if (next[0] !== previous[0] || next[1] !== previous[1]) {
    if (isVoiceMode.value) stopVoiceMode();
    else {
      microphoneRequestGeneration += 1;
      if (isRecording.value) stopRecording(false);
      else stopMicrophone();
      if (transcriptionController) {
        voiceGeneration += 1;
        transcriptionController.abort();
        transcriptionController = null;
        isTranscribing.value = false;
      }
    }
    stopSpeech();
  }
});

document.addEventListener("visibilitychange", onVisibilityChange);
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisibilityChange);
  stopVoiceMode();
  stopRecordingTimer();
  stopSpeech();
  stopMicrophone();
});

defineExpose({ speak, stopSpeech, activeSpeechKey });
</script>
