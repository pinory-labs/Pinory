import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { createVoiceController, type VoiceController, type VoiceEvents, type VoiceOptions } from "../app/voice-controller";
export type VoiceControlsHandle = Pick<VoiceController, "speak" | "stopSpeech"> & {
    activeSpeechKey: string;
};
export type VoiceControlsProps = VoiceOptions & VoiceEvents & {
    ref?: Ref<VoiceControlsHandle>;
    controller?: VoiceController;
};
export function VoiceControls(props: VoiceControlsProps) {
    const current = useRef(props);
    current.current = props;
    const [ownedController] = useState(() => createVoiceController(props, {
        onTranscript: (text, mode) => current.current.onTranscript(text, mode),
        onConfigure: kind => current.current.onConfigure(kind),
    }));
    const controller = props.controller ?? ownedController;
    const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
    useLayoutEffect(() => controller.updateOptions(props), [controller, props.projectId, props.sessionId, props.speechInputAvailable, props.speechOutputAvailable, props.canAutoSend, props.isStreaming, props.latestReplyId, props.latestReplyText]);
    useEffect(() => controller.connect(), [controller]);
    useImperativeHandle(props.ref, () => ({ speak: controller.speak, stopSpeech: controller.stopSpeech, activeSpeechKey: state.activeSpeechKey }), [controller, state.activeSpeechKey]);
    const attachPlayer = useCallback((element: HTMLAudioElement | null) => controller.attachPlayer(element), [controller]);
    const voiceModeTitle = state.isVoiceMode ? "结束连续语音会话"
        : !props.speechInputAvailable ? "请先配置语音转文字模型"
            : !props.speechOutputAvailable ? "请先配置文字转语音模型"
                : !props.canAutoSend ? "请先发送或清空草稿、附件和已选能力"
                    : "开启连续语音；识别内容会直接发送并朗读回复";
    const displayStatus = state.isRecording ? `${state.statusText || "正在录音"} · ${state.recordingSeconds} 秒` : state.statusText;
    return <div className="voice-controls" role="group" aria-label="语音输入和语音会话">
    <button className={`composer-icon-button voice-control-button${state.isRecording ? " recording" : ""}${state.isTranscribing ? " busy" : ""}`} type="button" disabled={state.isAcquiringMicrophone || state.isTranscribing || state.isVoiceMode || props.isStreaming || !props.projectId} aria-label={state.isRecording ? "结束录音并转写" : "开始语音输入"} title={!props.projectId ? "先选择项目" : !props.speechInputAvailable ? "配置语音转文字模型" : state.isRecording ? "结束录音并转写" : "语音输入，转写后可编辑"} onClick={() => void controller.onManualRecordClick()}>
      {!state.isRecording ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/></svg>
            : <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>}
      {state.isRecording && <span>结束</span>}
    </button>
    <button className={`composer-tool-button voice-mode-button${state.isVoiceMode ? " enabled" : ""}`} type="button" disabled={!state.isVoiceMode && (state.isAcquiringMicrophone || state.isRecording || state.isTranscribing || props.isStreaming || !props.projectId || !props.canAutoSend)} aria-pressed={state.isVoiceMode} title={voiceModeTitle} onClick={() => void controller.toggleVoiceMode()}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4M7 6v12M11 3v18M15 7v10M19 10v4M22 11v2"/></svg>
      <span>{state.isVoiceMode ? "结束会话" : "语音会话"}</span>
    </button>
    {state.statusText && <span className={`voice-status${state.statusKind === "error" ? " error" : ""}${state.isVoiceMode || state.isRecording ? " active" : ""}`} title={state.statusText} role="status" aria-live="polite">{displayStatus}</span>}
    {state.speechAudioUrl && <div className="voice-audio-player">
      <audio ref={attachPlayer} src={state.speechAudioUrl} controls preload="auto" aria-label="语音播放控制"/>
      <button type="button" aria-label="关闭语音播放器" title="关闭语音播放器" onClick={controller.stopSpeech}>×</button>
    </div>}
  </div>;
}
