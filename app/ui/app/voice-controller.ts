import { splitSpeechText } from "./speech-text.ts";
export type TranscriptMode = "draft" | "send";
export type VoiceCapabilityKind = "speechToText" | "textToSpeech";
export type VoiceOptions = {
    projectId: string;
    sessionId: string;
    speechInputAvailable: boolean;
    speechOutputAvailable: boolean;
    canAutoSend: boolean;
    isStreaming: boolean;
    latestReplyId: string;
    latestReplyText: string;
};
export type VoiceEvents = {
    onTranscript: (text: string, mode: TranscriptMode) => void;
    onConfigure: (kind: VoiceCapabilityKind) => void;
};
export type VoiceSnapshot = {
    isRecording: boolean;
    isTranscribing: boolean;
    isAcquiringMicrophone: boolean;
    isVoiceMode: boolean;
    recordingSeconds: number;
    statusText: string;
    statusKind: "info" | "error";
    activeSpeechKey: string;
    speechAudioUrl: string;
};
/** Owns media and request lifetimes; UI frameworks only subscribe and attach the player. */
export function createVoiceController(initial: VoiceOptions, events: VoiceEvents) {
    let props = initial;
    let state: VoiceSnapshot = { isRecording: false, isTranscribing: false, isAcquiringMicrophone: false, isVoiceMode: false, recordingSeconds: 0, statusText: "", statusKind: "info", activeSpeechKey: "", speechAudioUrl: "" };
    const listeners = new Set<() => void>();
    let disposed = true;
    let acquisitionSequence = 0;
    function update(patch: Partial<VoiceSnapshot>) {
        if (Object.entries(patch).every(([key, value]) => state[key as keyof VoiceSnapshot] === value))
            return;
        state = { ...state, ...patch };
        for (const listener of listeners)
            listener();
    }
    let speechPlayerElement: HTMLAudioElement | null = null;
    const playerWaiters = new Set<(element: HTMLAudioElement | null) => void>();
    function attachPlayer(element: HTMLAudioElement | null) {
        speechPlayerElement = element;
        if (element)
            for (const resolve of [...playerWaiters])
                resolve(element);
    }
    function waitForPlayer(signal: AbortSignal): Promise<HTMLAudioElement | null> {
        if (signal.aborted)
            return Promise.resolve(null);
        if (speechPlayerElement)
            return Promise.resolve(speechPlayerElement);
        return new Promise(resolve => {
            const finish = (element: HTMLAudioElement | null) => { playerWaiters.delete(finish); signal.removeEventListener("abort", abort); resolve(element); };
            const abort = () => finish(null);
            playerWaiters.add(finish);
            signal.addEventListener("abort", abort, { once: true });
        });
    }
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
    let recordingDiscard: {
        value: boolean;
    } | null = null;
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
    const maxRecordingMs = 5 * 60000;
    const idleRecordingSegmentMs = 25000;
    const endOfSpeechSilenceMs = 1250;
    const minimumSpeechMs = 400;
    async function onManualRecordClick() {
        if (disposed)
            return;
        if (state.isRecording) {
            stopRecording(true);
            return;
        }
        if (!props.speechInputAvailable) {
            events.onConfigure("speechToText");
            return;
        }
        if (!props.projectId || state.isAcquiringMicrophone || state.isTranscribing || state.isVoiceMode || props.isStreaming)
            return;
        await beginManualRecording();
    }
    async function beginManualRecording() {
        const projectId = props.projectId;
        const sessionId = props.sessionId;
        const acquisition = ++acquisitionSequence;
        update({ isAcquiringMicrophone: true });
        try {
            if (!await openMicrophone(projectId, sessionId))
                return;
            recordingPurpose = "draft";
            beginRecording();
            setStatus("正在录音，可点麦克风结束", "info");
        }
        catch (error) {
            if (acquisition !== acquisitionSequence || disposed)
                return;
            setStatus(readableError(error), "error");
            stopMicrophone();
        }
        finally {
            if (acquisition === acquisitionSequence)
                update({ isAcquiringMicrophone: false });
        }
    }
    async function toggleVoiceMode() {
        if (disposed)
            return;
        if (state.isVoiceMode) {
            stopVoiceMode();
            return;
        }
        if (!props.speechInputAvailable) {
            events.onConfigure("speechToText");
            return;
        }
        if (!props.speechOutputAvailable) {
            events.onConfigure("textToSpeech");
            return;
        }
        if (!props.canAutoSend || props.isStreaming || state.isRecording || state.isTranscribing || !props.projectId)
            return;
        if (state.isAcquiringMicrophone)
            return;
        const projectId = props.projectId;
        const sessionId = props.sessionId;
        const acquisition = ++acquisitionSequence;
        update({ isAcquiringMicrophone: true });
        stopSpeech();
        try {
            if (!await openMicrophone(projectId, sessionId))
                return;
            const requestGeneration = microphoneRequestGeneration;
            if (typeof window.AudioContext === "undefined")
                throw new Error("此浏览器不支持连续语音识别");
            const context = new AudioContext();
            audioContext = context;
            await context.resume();
            if (disposed || requestGeneration !== microphoneRequestGeneration || projectId !== props.projectId || sessionId !== props.sessionId || !mediaStream) {
                if (context.state !== "closed")
                    void context.close().catch(() => undefined);
                if (audioContext === context)
                    audioContext = null;
                return;
            }
            const source = audioContext.createMediaStreamSource(mediaStream);
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 512;
            analyser.smoothingTimeConstant = 0.25;
            source.connect(analyser);
            update({ isVoiceMode: true });
            voiceGeneration += 1;
            waitingForAgentStart = false;
            agentTurnActive = false;
            recordingPurpose = "send";
            speechStartedAt = 0;
            beginRecording();
            setStatus("等待你说话", "info");
            startVoiceActivityDetection();
        }
        catch (error) {
            if (acquisition !== acquisitionSequence || disposed)
                return;
            stopVoiceMode(readableError(error), "error");
        }
        finally {
            if (acquisition === acquisitionSequence)
                update({ isAcquiringMicrophone: false });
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
        if (disposed || generation !== microphoneRequestGeneration || projectId !== props.projectId || sessionId !== props.sessionId || document.visibilityState === "hidden") {
            for (const track of stream.getTracks())
                track.stop();
            return false;
        }
        mediaStream = stream;
        return true;
    }
    function beginRecording() {
        if (disposed)
            return;
        const stream = mediaStream;
        if (!stream || typeof MediaRecorder === "undefined")
            throw new Error("此浏览器不支持录音");
        const mimeType = preferredRecordingMimeType();
        const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        mediaRecorder = recorder;
        const chunks: Blob[] = [];
        const discard = { value: false };
        recordingDiscard = discard;
        const purpose = recordingPurpose;
        const generation = voiceGeneration;
        recordingStartedAt = Date.now();
        update({ isRecording: true, recordingSeconds: 0 });
        recorder.addEventListener("dataavailable", event => {
            if (event.data.size > 0)
                chunks.push(event.data);
        });
        recorder.addEventListener("error", event => {
            if (disposed || mediaRecorder !== recorder || generation !== voiceGeneration)
                return;
            const error = event instanceof ErrorEvent && event.error instanceof Error ? event.error : new Error("浏览器录音失败");
            setStatus(readableError(error), "error");
            if (state.isVoiceMode)
                stopVoiceMode(readableError(error), "error");
            else
                stopRecording(false);
        }, { once: true });
        recorder.addEventListener("stop", () => {
            if (mediaRecorder !== recorder)
                return;
            const shouldDiscard = discard.value;
            const type = recorder.mimeType || chunks.find(item => item.type)?.type || "audio/webm";
            mediaRecorder = null;
            recordingDiscard = null;
            update({ isRecording: false });
            stopRecordingTimer();
            if (disposed || generation !== voiceGeneration)
                return;
            if (purpose === "draft")
                stopMicrophone();
            if (shouldDiscard) {
                if (state.isVoiceMode && !waitingForAgentStart && !agentTurnActive && !state.isTranscribing) {
                    resumeVoiceListening();
                    setStatus("等待你说话", "info");
                }
                return;
            }
            const blob = new Blob(chunks, { type });
            void transcribeRecording(blob, purpose, generation);
        }, { once: true });
        recorder.start(250);
        durationTimer = window.setInterval(() => {
            update({ recordingSeconds: Math.floor((Date.now() - recordingStartedAt) / 1000) });
            if (Date.now() - recordingStartedAt >= maxRecordingMs)
                stopRecording(true);
        }, 250);
    }
    function preferredRecordingMimeType(): string {
        if (typeof MediaRecorder.isTypeSupported !== "function")
            return "";
        return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"]
            .find(type => MediaRecorder.isTypeSupported(type)) ?? "";
    }
    function stopRecording(keepAudio: boolean) {
        const recorder = mediaRecorder;
        if (!recorder || recorder.state === "inactive")
            return;
        if (recordingDiscard)
            recordingDiscard.value = !keepAudio;
        try {
            recorder.stop();
        }
        catch {
            if (recordingDiscard)
                recordingDiscard.value = true;
        }
    }
    function startVoiceActivityDetection() {
        if (!analyser || !state.isVoiceMode)
            return;
        const samples = new Uint8Array(analyser.fftSize);
        vadTimer = window.setInterval(() => {
            if (!state.isVoiceMode || !analyser || props.isStreaming || state.isTranscribing || waitingForAgentStart || agentTurnActive)
                return;
            if (!state.isRecording) {
                try {
                    recordingPurpose = "send";
                    speechStartedAt = 0;
                    beginRecording();
                }
                catch (error) {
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
                }
                else
                    detectedVoiceFrames = 0;
                if (Date.now() - recordingStartedAt >= idleRecordingSegmentMs)
                    stopRecording(false);
                return;
            }
            if (state.isRecording) {
                if (rms > 0.022)
                    lastVoiceAt = Date.now();
                if (Date.now() - lastVoiceAt >= endOfSpeechSilenceMs && Date.now() - speechStartedAt >= minimumSpeechMs) {
                    stopRecording(true);
                }
                else if (Date.now() - recordingStartedAt >= maxRecordingMs) {
                    stopRecording(true);
                }
                return;
            }
        }, 100);
    }
    async function transcribeRecording(blob: Blob, mode: TranscriptMode, generation: number) {
        if (disposed || generation !== voiceGeneration)
            return;
        if (!blob.size || !props.projectId) {
            if (state.isVoiceMode) {
                setStatus("没有录到清楚的语音，请再说一次", "info");
                resumeVoiceListening();
            }
            return;
        }
        const projectId = props.projectId;
        const sessionId = props.sessionId;
        const controller = new AbortController();
        transcriptionController = controller;
        update({ isTranscribing: true });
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
            const result = await response.json().catch(() => ({})) as {
                text?: string;
                error?: string;
            };
            if (!response.ok)
                throw new Error(result.error || `HTTP ${response.status}`);
            if (disposed || controller.signal.aborted || generation !== voiceGeneration || projectId !== props.projectId || sessionId !== props.sessionId)
                return;
            const text = result.text?.trim() ?? "";
            if (!text) {
                setStatus("没有识别到语音，请再试一次", "error");
                return;
            }
            if (mode === "send") {
                waitingForAgentStart = true;
                setStatus(`已识别并发送：${shortPreview(text)}`, "info");
            }
            events.onTranscript(text, mode);
            if (mode === "send") {
                noAgentStartTimer = window.setTimeout(() => {
                    noAgentStartTimer = null;
                    if (waitingForAgentStart && state.isVoiceMode) {
                        waitingForAgentStart = false;
                        setStatus("没有启动回复，继续等待语音", "info");
                        resumeVoiceListening();
                    }
                }, 15000);
            }
            else {
                setStatus("转写完成，已放入输入框供你修改", "info");
            }
        }
        catch (error) {
            if (!controller.signal.aborted && generation === voiceGeneration)
                setStatus(readableError(error), "error");
        }
        finally {
            const current = transcriptionController === controller;
            if (current) {
                transcriptionController = null;
                update({ isTranscribing: false });
            }
            if (current && !disposed && generation === voiceGeneration && state.isVoiceMode && mode === "send" && !waitingForAgentStart && !agentTurnActive) {
                if (state.statusKind !== "error")
                    setStatus("等待你说话", "info");
                resumeVoiceListening();
            }
        }
    }
    function stopVoiceMode(message = "", kind: "info" | "error" = "info") {
        if (noAgentStartTimer !== null)
            window.clearTimeout(noAgentStartTimer);
        noAgentStartTimer = null;
        waitingForAgentStart = false;
        agentTurnActive = false;
        voiceGeneration += 1;
        microphoneRequestGeneration += 1;
        if (transcriptionController)
            transcriptionController.abort();
        transcriptionController = null;
        update({ isTranscribing: false });
        if (mediaRecorder && state.isRecording)
            stopRecording(false);
        update({ isVoiceMode: false });
        stopVoiceDetection();
        stopMicrophone();
        stopSpeech();
        setStatus(message, kind);
    }
    function resumeVoiceListening() {
        if (!state.isVoiceMode || state.isRecording || state.isTranscribing || waitingForAgentStart || agentTurnActive || props.isStreaming)
            return;
        if (!props.canAutoSend) {
            stopVoiceMode();
            return;
        }
        try {
            recordingPurpose = "send";
            speechStartedAt = 0;
            detectedVoiceFrames = 0;
            beginRecording();
        }
        catch (error) {
            stopVoiceMode(readableError(error), "error");
        }
    }
    function stopVoiceDetection() {
        if (vadTimer !== null)
            window.clearInterval(vadTimer);
        vadTimer = null;
        const context = audioContext;
        audioContext = null;
        analyser = null;
        if (context && context.state !== "closed")
            void context.close().catch(() => undefined);
    }
    function stopMicrophone() {
        for (const track of mediaStream?.getTracks() ?? [])
            track.stop();
        mediaStream = null;
    }
    function stopRecordingTimer() {
        if (durationTimer !== null)
            window.clearInterval(durationTimer);
        durationTimer = null;
    }
    function setStatus(text: string, kind: "info" | "error") {
        update({ statusText: text });
        update({ statusKind: kind });
    }
    function shortPreview(text: string): string {
        const normalized = text.replace(/\s+/g, " ").trim();
        return normalized.length > 24 ? `${normalized.slice(0, 24)}…` : normalized;
    }
    function readableError(error: unknown): string {
        const message = error instanceof Error ? error.message : String(error);
        if (/NotAllowedError|Permission denied|Permission dismissed/i.test(message))
            return "没有麦克风权限，请允许浏览器使用麦克风";
        if (/NotFoundError|DevicesNotFoundError/i.test(message))
            return "没有找到可用的麦克风";
        if (/NotReadableError|TrackStartError/i.test(message))
            return "麦克风正被其他应用占用";
        return message || "语音操作失败";
    }
    async function speak(text: string, key = ""): Promise<boolean> {
        if (disposed)
            return false;
        const original = text.trim();
        const normalized = Array.from(original).slice(0, 10000).join("");
        const wasTrimmed = normalized.length < Array.from(original).length;
        if (!normalized)
            return false;
        if (!props.speechOutputAvailable) {
            events.onConfigure("textToSpeech");
            return false;
        }
        stopSpeech();
        const controller = new AbortController();
        const projectId = props.projectId;
        speechController = controller;
        update({ activeSpeechKey: key || "voice-mode" });
        try {
            const chunks = splitSpeechText(normalized, 3500);
            for (let index = 0; index < chunks.length; index += 1) {
                if (controller.signal.aborted)
                    return false;
                setStatus(chunks.length > 1 ? `正在生成语音 ${index + 1}/${chunks.length}` : "正在生成语音", "info");
                const response = await fetch("/api/speech/synthesize", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ projectId, text: chunks[index] }),
                    signal: controller.signal
                });
                if (!response.ok) {
                    const result = await response.json().catch(() => ({})) as {
                        error?: string;
                    };
                    throw new Error(result.error || `HTTP ${response.status}`);
                }
                const blob = await response.blob();
                if (controller.signal.aborted)
                    return false;
                const url = URL.createObjectURL(blob);
                releaseActiveAudio();
                activeAudioUrl = url;
                await playAudio(url, controller.signal);
                if (controller.signal.aborted)
                    return false;
                if (state.isVoiceMode || index < chunks.length - 1)
                    releaseActiveAudio();
            }
            if (state.activeSpeechKey === (key || "voice-mode")) {
                setStatus(wasTrimmed ? "回复较长，已朗读前 10,000 字" : "语音播放完成", "info");
            }
            return true;
        }
        catch (error) {
            if (!controller.signal.aborted)
                setStatus(readableError(error), "error");
            return false;
        }
        finally {
            if (speechController === controller) {
                speechController = null;
                if (state.activeSpeechKey === (key || "voice-mode"))
                    update({ activeSpeechKey: "" });
                if (state.isVoiceMode || controller.signal.aborted)
                    releaseActiveAudio();
                else
                    activeAudio = null;
            }
        }
    }
    async function playAudio(url: string, signal: AbortSignal): Promise<void> {
        update({ speechAudioUrl: url });
        const audio = await waitForPlayer(signal);
        if (signal.aborted)
            return;
        if (!audio)
            throw new Error("语音播放器不可用");
        activeAudio = audio;
        return new Promise((resolve, reject) => {
            let finished = false;
            const finish = (error?: Error) => {
                if (finished)
                    return;
                finished = true;
                audio.removeEventListener("ended", onEnded);
                audio.removeEventListener("error", onError);
                signal.removeEventListener("abort", onAbort);
                finishAudio = null;
                if (error)
                    reject(error);
                else
                    resolve();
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
        update({ activeSpeechKey: "" });
    }
    function releaseActiveAudio() {
        if (activeAudio) {
            activeAudio.pause();
            activeAudio.removeAttribute("src");
            activeAudio.load();
        }
        activeAudio = null;
        update({ speechAudioUrl: "" });
        if (activeAudioUrl)
            URL.revokeObjectURL(activeAudioUrl);
        activeAudioUrl = "";
    }
    function onVisibilityChange() {
        if (document.visibilityState === "hidden") {
            acquisitionSequence += 1;
            microphoneRequestGeneration += 1;
            if (state.isVoiceMode)
                stopVoiceMode();
            else {
                voiceGeneration += 1;
                if (state.isRecording)
                    stopRecording(false);
                stopMicrophone();
                transcriptionController?.abort();
                transcriptionController = null;
                update({ isTranscribing: false });
            }
            update({ isAcquiringMicrophone: false });
            stopSpeech();
        }
    }
    async function handleStreamingChange(streaming: boolean, previous: boolean) {
        const generation = voiceGeneration;
        if (streaming) {
            if (noAgentStartTimer !== null)
                window.clearTimeout(noAgentStartTimer);
            noAgentStartTimer = null;
            waitingForAgentStart = false;
            turnReplyBaseline = props.latestReplyId;
            if (state.isVoiceMode) {
                agentTurnActive = true;
                if (state.isRecording)
                    stopRecording(false);
                setStatus("Agent 正在回复", "info");
            }
            else if (state.isRecording) {
                stopRecording(false);
            }
            return;
        }
        if (!previous || !state.isVoiceMode || !agentTurnActive)
            return;
        let replyId = "";
        let replyText = "";
        const startedAt = Date.now();
        while (!disposed && generation === voiceGeneration && state.isVoiceMode && !props.isStreaming && Date.now() - startedAt < 4000) {
            if (props.latestReplyId && props.latestReplyId !== turnReplyBaseline && props.latestReplyText.trim()) {
                replyId = props.latestReplyId;
                replyText = props.latestReplyText.trim();
                break;
            }
            await new Promise(resolve => window.setTimeout(resolve, 120));
        }
        if (disposed || generation !== voiceGeneration || !state.isVoiceMode)
            return;
        if (replyText && replyId && replyId !== lastAutoReadId) {
            lastAutoReadId = replyId;
            const played = await speak(replyText, replyId);
            if (disposed || generation !== voiceGeneration)
                return;
            if (!played && state.statusKind === "error") {
                stopVoiceMode(state.statusText, "error");
                return;
            }
        }
        agentTurnActive = false;
        if (state.isVoiceMode) {
            setStatus(replyText ? "等待你说话" : "回复中没有可朗读文字，继续等待", "info");
            resumeVoiceListening();
        }
    }
    function resetScope() {
        acquisitionSequence++;
        stopVoiceMode();
        stopRecordingTimer();
        stopSpeech();
        stopMicrophone();
        update({ isAcquiringMicrophone: false });
    }
    function updateOptions(next: VoiceOptions) {
        const previous = props;
        props = next;
        if (previous.projectId !== next.projectId || previous.sessionId !== next.sessionId) {
            resetScope();
            return;
        }
        if (previous.isStreaming !== next.isStreaming)
            void handleStreamingChange(next.isStreaming, previous.isStreaming);
        if (previous.canAutoSend !== next.canAutoSend && state.isVoiceMode && !next.canAutoSend && !waitingForAgentStart && !agentTurnActive)
            stopVoiceMode();
    }
    function connect() {
        disposed = false;
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => { disposed = true; document.removeEventListener("visibilitychange", onVisibilityChange); resetScope(); for (const finish of [...playerWaiters])
            finish(null); };
    }
    return { getSnapshot: () => state, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, connect, updateOptions, attachPlayer, onManualRecordClick, toggleVoiceMode, speak, stopSpeech };
}
export type VoiceController = ReturnType<typeof createVoiceController>;
