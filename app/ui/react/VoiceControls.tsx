import { useUiText } from "../app/interface-messages";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { createVoiceController, type VoiceController, type VoiceEvents, type VoiceOptions } from "../app/voice-controller";
export type VoiceControlsHandle = Pick<VoiceController, "speak" | "stopSpeech"> & {
    activeSpeechKey: string;
};
export type VoiceControlsProps = VoiceOptions & VoiceEvents & {
    ref?: Ref<VoiceControlsHandle>;
    controller?: VoiceController;
    draftOnly?: boolean;
};
export function VoiceControls(props: VoiceControlsProps) {
  const text = useUiText();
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
    const voiceModeTitle = state.isVoiceMode ? text("endHandsFreeVoice")
        : !props.speechInputAvailable ? text("configureTranscriptionFirst")
            : !props.speechOutputAvailable ? text("configureSpeechFirst")
                : !props.canAutoSend ? text("clearDraftForVoice")
                    : text("handsFreeVoiceHint");
    const status = typeof state.status === "string" ? state.status : text(state.status.key, state.status.args);
    const displayStatus = state.isRecording ? text("voiceRecordingDuration", {
        status: status || text("recordingVoice"), seconds: state.recordingSeconds,
    }) : status;
    return <div className="voice-controls" role="group" aria-label={text("voiceControls")}>
    <button className={`composer-icon-button voice-control-button${state.isRecording ? " recording" : ""}${state.isTranscribing ? " busy" : ""}`} type="button" disabled={state.isAcquiringMicrophone || state.isTranscribing || state.isVoiceMode || props.isStreaming || !props.projectId} aria-label={state.isRecording ? text("stopAndTranscribe") : text("startVoiceInput")} title={!props.projectId ? text("chooseProjectFirst") : !props.speechInputAvailable ? text("configureTranscription") : state.isRecording ? text("stopAndTranscribe") : text("voiceInputHint")} onClick={() => void controller.onManualRecordClick()}>
      {!state.isRecording ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/></svg>
            : <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>}
      {state.isRecording && <span>{text("finishVoiceInput")}</span>}
    </button>
    {!props.draftOnly && <button className={`composer-tool-button voice-mode-button${state.isVoiceMode ? " enabled" : ""}`} type="button" disabled={!state.isVoiceMode && (state.isAcquiringMicrophone || state.isRecording || state.isTranscribing || props.isStreaming || !props.projectId || !props.canAutoSend)} aria-pressed={state.isVoiceMode} title={voiceModeTitle} onClick={() => void controller.toggleVoiceMode()}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4M7 6v12M11 3v18M15 7v10M19 10v4M22 11v2"/></svg>
      <span>{state.isVoiceMode ? text("endVoiceConversation") : text("startVoiceConversation")}</span>
    </button>}
    {displayStatus && <span className={`voice-status${state.statusKind === "error" ? " error" : ""}${state.isVoiceMode || state.isRecording ? " active" : ""}`} role="status" aria-live="polite">{displayStatus}</span>}
    {state.speechAudioUrl && <div className="voice-audio-player">
      <audio ref={attachPlayer} src={state.speechAudioUrl} controls preload="auto" aria-label={text("voicePlaybackControls")}/>
      <button type="button" aria-label={text("closeVoicePlayer")} title={text("closeVoicePlayer")} onClick={controller.stopSpeech}>×</button>
    </div>}
  </div>;
}
