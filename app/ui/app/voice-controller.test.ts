import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createVoiceController, type VoiceOptions } from "./voice-controller.ts";
const options: VoiceOptions = { projectId: "a", sessionId: "one", speechInputAvailable: true, speechOutputAvailable: true, canAutoSend: true, isStreaming: false, latestReplyId: "", latestReplyText: "" };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function environment(t: TestContext) {
    const restores: Array<() => void> = [], disposers: Array<() => void> = [];
    t.after(() => { for (const dispose of disposers)
        dispose(); for (const restore of restores.reverse())
        restore(); });
    const replace = (key: string, value: unknown) => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, value });
        restores.push(() => { if (previous)
            Object.defineProperty(globalThis, key, previous);
        else
            Reflect.deleteProperty(globalThis, key); });
    };
    const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const tracks: Array<{
        stopped: number;
        stop: () => void;
    }> = [];
    const stream = () => {
        const track = { stopped: 0, stop() { this.stopped++; } };
        tracks.push(track);
        return { getTracks: () => [track] } as unknown as MediaStream;
    };
    const mediaDevices = { getUserMedia: async () => stream() };
    const recorders: FakeRecorder[] = [];
    class FakeRecorder extends EventTarget {
        static isTypeSupported() { return true; }
        state = "inactive";
        mimeType = "audio/webm";
        constructor(..._args: unknown[]) { super(); recorders.push(this); }
        start() { this.state = "recording"; }
        stop() {
            this.state = "inactive";
            queueMicrotask(() => { this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["voice"]) })); this.dispatchEvent(new Event("stop")); });
      }
    }
    class FakeAudioContext {
        state = "running";
        destination = {};
        async resume() { }
        async close() { this.state = "closed"; }
        createMediaStreamSource() { return { connect() { } }; }
        createAnalyser() { return { fftSize: 512, smoothingTimeConstant: 0.25, getFloatTimeDomainData(data: Float32Array) { data.fill(0); } }; }
    }
    replace("document", document);
    replace("window", globalThis);
    replace("navigator", { mediaDevices });
    replace("MediaRecorder", FakeRecorder);
    replace("AudioContext", FakeAudioContext);
    return { document, tracks, stream, mediaDevices, recorders, onDispose: (dispose: () => void) => disposers.push(dispose) };
}

test("idle initialization, scope reset, and disconnect keep voice status empty", (t) => {
    const env = environment(t);
    const controller = createVoiceController(options, { onTranscript() {}, onConfigure() {} });
    const disconnect = controller.connect();
    assert.equal(controller.getSnapshot().statusText, "");
    controller.updateOptions({ ...options, projectId: "b" });
    assert.equal(controller.getSnapshot().statusText, "");
    disconnect();
    assert.equal(controller.getSnapshot().statusText, "");
    assert.equal(env.tracks.length, 0);
});
test("continuous voice ending because the draft changed leaves no composer status", async (t) => {
    const env = environment(t);
    const controller = createVoiceController(options, { onTranscript() { }, onConfigure() { } });
    const disconnect = controller.connect();
    env.onDispose(disconnect);
    await controller.toggleVoiceMode();
    assert.equal(controller.getSnapshot().isVoiceMode, true);
    controller.updateOptions({ ...options, canAutoSend: false });
    assert.equal(controller.getSnapshot().isVoiceMode, false);
    assert.equal(controller.getSnapshot().statusText, "");
});
test("configuration actions do not acquire a microphone or submit speech", async (t) => {
    const env = environment(t);
    const configure: string[] = [];
    const controller = createVoiceController({ ...options, speechInputAvailable: false }, { onTranscript() { assert.fail(); }, onConfigure: kind => configure.push(kind) });
    const disconnect = controller.connect();
    env.onDispose(disconnect);
    await controller.onManualRecordClick();
    await controller.toggleVoiceMode();
    assert.deepEqual(configure, ["speechToText", "speechToText"]);
    assert.equal(env.tracks.length, 0);
});
test("microphone permission arriving after a project switch or unmount releases its tracks", async (t) => {
    const env = environment(t);
    const pending = deferred<MediaStream>();
    t.mock.method(env.mediaDevices, "getUserMedia", () => pending.promise);
    const controller = createVoiceController(options, { onTranscript() { assert.fail(); }, onConfigure() { } });
    const disconnect = controller.connect();
    const acquisition = controller.onManualRecordClick();
    controller.updateOptions({ ...options, projectId: "b" });
    disconnect();
    pending.resolve(env.stream());
    await acquisition;
    assert.equal(env.tracks[0]!.stopped, 1);
    assert.equal(env.recorders.length, 0);
    assert.equal(controller.getSnapshot().isAcquiringMicrophone, false);
});
test("discarded recorders and aborted transcriptions cannot publish into the next project", async (t) => {
    const env = environment(t);
    const pending = deferred<Response>();
    const transcripts: string[] = [];
    let signal: AbortSignal | null = null;
    t.mock.method(globalThis, "fetch", (_url: unknown, init?: RequestInit) => { signal = init?.signal as AbortSignal; return pending.promise; });
    const controller = createVoiceController(options, { onTranscript: text => transcripts.push(text), onConfigure() { } });
    const disconnect = controller.connect();
    env.onDispose(disconnect);
    await controller.onManualRecordClick();
    await controller.onManualRecordClick();
    await flush();
    assert.equal(controller.getSnapshot().isTranscribing, true);
    controller.updateOptions({ ...options, projectId: "b" });
    assert.equal((signal as unknown as AbortSignal).aborted, true);
    await controller.onManualRecordClick();
    pending.resolve(Response.json({ text: "belongs to a" }));
    await flush();
    assert.deepEqual(transcripts, []);
    assert.equal(controller.getSnapshot().isRecording, true);
    assert.equal(controller.getSnapshot().isTranscribing, false);
    assert.equal(env.recorders.length, 2);
});
test("connect cleanup supports StrictMode remount and hidden pages release active recording", async (t) => {
    const env = environment(t);
    let requests = 0;
    t.mock.method(globalThis, "fetch", async () => { requests++; return Response.json({ text: "hello" }); });
    const transcripts: string[] = [];
    const controller = createVoiceController(options, { onTranscript: text => transcripts.push(text), onConfigure() { } });
    controller.connect()();
    const disconnect = controller.connect();
    env.onDispose(disconnect);
    await controller.onManualRecordClick();
    env.document.visibilityState = "hidden";
    env.document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    assert.equal(env.tracks[0]!.stopped, 1);
    assert.equal(requests, 0);
    assert.equal(controller.getSnapshot().isRecording, false);
    env.document.visibilityState = "visible";
    await controller.onManualRecordClick();
    await controller.onManualRecordClick();
    await flush();
    assert.equal(requests, 1);
    assert.deepEqual(transcripts, ["hello"]);
});
test("cancelled speech does not release a newer player's audio or leave a pending playback promise", async (t) => {
    const env = environment(t);
    const first = deferred<Response>();
    let calls = 0;
    t.mock.method(globalThis, "fetch", () => ++calls === 1 ? first.promise : Promise.resolve(new Response("audio")));
    const controller = createVoiceController(options, { onTranscript() { }, onConfigure() { } });
    const disconnect = controller.connect();
    env.onDispose(disconnect);
    const old = controller.speak("first", "first");
    const current = controller.speak("second", "second");
    await flush();
    const url = controller.getSnapshot().speechAudioUrl;
    assert.ok(url);
    const audio = Object.assign(new EventTarget(), { play: async () => { }, pause() { }, removeAttribute() { }, load() { } }) as unknown as HTMLAudioElement;
    controller.attachPlayer(audio);
    await flush();
    first.resolve(new Response("old audio"));
    assert.equal(await old, false);
    assert.equal(controller.getSnapshot().speechAudioUrl, url);
    assert.equal(controller.getSnapshot().activeSpeechKey, "second");
    audio.dispatchEvent(new Event("ended"));
    assert.equal(await current, true);
    controller.stopSpeech();
    assert.equal(controller.getSnapshot().speechAudioUrl, "");
});
