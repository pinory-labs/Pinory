import type { AdapterHttp } from "./media-adapters.ts";
import type { ResolvedCapabilityModel, SpeechRequestOptions } from "./index.ts";

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function pcmToWav(bytes: Buffer, sampleRate = 24000): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(bytes.length + 36, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(bytes.length, 40);
  return Buffer.concat([header, bytes]);
}

export async function requestProviderSpeech(http: AdapterHttp, resolved: ResolvedCapabilityModel, options: SpeechRequestOptions): Promise<Buffer> {
  const { api, id } = resolved.model;
  if (api === "elevenlabs-speech") {
    const output = options.format === "opus" ? "opus_48000_64" : "mp3_44100_128";
    return http.binary(`/text-to-speech/${encodeURIComponent(options.voice)}?output_format=${output}`, {
      method: "POST", headers: { "Content-Type": "application/json", "xi-api-key": resolved.apiKey },
      body: JSON.stringify({ text: options.text, model_id: id })
    });
  }
  if (api === "xai-speech") {
    const body: Record<string, unknown> = { text: options.text, voice_id: options.voice, language: options.language || "en" };
    if (options.format !== "mp3" || options.sampleRate !== undefined || options.bitRate !== undefined) body.output_format = {
      codec: options.format, ...(options.sampleRate !== undefined ? { sample_rate: options.sampleRate } : {}),
      ...(options.format === "mp3" && options.bitRate !== undefined ? { bit_rate: options.bitRate } : {})
    };
    if (options.speed !== undefined && options.speed !== 1) body.speed = options.speed;
    if (options.optimizeStreamingLatency) body.optimize_streaming_latency = options.optimizeStreamingLatency;
    if (options.textNormalization !== undefined) body.text_normalization = options.textNormalization;
    return http.binary("/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  if (api === "minimax-speech" || api === "minimax-speech-legacy") {
    const route = api === "minimax-speech" ? "t2a_v2" : "text_to_speech";
    const url = new URL(resolved.baseUrl);
    if (!url.pathname.endsWith(`/${route}`)) url.pathname = `${url.pathname.replace(/\/$/, "")}/${route}`;
    if (options.groupId && !url.searchParams.has("GroupId")) url.searchParams.set("GroupId", options.groupId);
    const body = api === "minimax-speech" ? { model: id, text: options.text,
      voice_setting: { voice_id: options.voice, speed: options.speed ?? 1, vol: options.volume ?? 1, pitch: options.pitch ?? 0, emotion: options.emotion ?? "neutral" },
      audio_setting: { sample_rate: options.sampleRate ?? 32000, bitrate: options.bitRate ?? 128000, format: "mp3", channel: 1 }
    } : { model: id, text: options.text, voice_id: options.voice };
    if (api === "minimax-speech-legacy") {
      const bytes = await http.binary(url.href, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (bytes.toString("utf8", 0, 128).trimStart().startsWith("{")) {
        throw new Error("MiniMax 旧版接口返回 JSON 而非音频：" + bytes.toString("utf8"));
      }
      return bytes;
    }
    const output = record(await http.json(url.href, body));
    const status = record(output.base_resp);
    if (status.status_code !== undefined && status.status_code !== 0) throw new Error(`MiniMax 语音生成失败：${JSON.stringify(status)}`);
    const audio = record(output.data).audio;
    if (typeof audio !== "string" || !audio || audio.length % 2 || !/^[0-9a-f]+$/i.test(audio)) throw new Error("MiniMax 没有返回有效的十六进制音频");
    return Buffer.from(audio, "hex");
  }
  if (api === "mistral-speech") {
    const output = record(await http.json("/audio/speech", { model: id, input: options.text, voice_id: options.voice, response_format: options.format }));
    if (typeof output.audio_data !== "string" || !output.audio_data) throw new Error("Mistral 没有返回 audio_data");
    return Buffer.from(output.audio_data, "base64");
  }
  if (api === "google-speech") {
    const base = resolved.baseUrl.replace(/\/(v1beta|v1)\/?$/i, "");
    const prompt = options.instructions ? `${options.instructions}\n\n${options.text}` : options.text;
    const output = record(await http.json(`${base}/v1beta/models/${encodeURIComponent(id.replace(/^models\//, ""))}:generateContent`, {
      contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voice } } } }
    }, { "x-goog-api-key": resolved.apiKey }));
    const candidates = Array.isArray(output.candidates) ? output.candidates : [];
    const parts = record(record(candidates[0]).content).parts;
    const part = Array.isArray(parts) ? parts.find(item => record(item).inlineData || record(item).inline_data) : undefined;
    const inline = record(record(part).inlineData ?? record(part).inline_data);
    if (typeof inline.data !== "string" || !inline.data) throw new Error("Gemini 没有返回音频");
    const bytes = Buffer.from(inline.data, "base64");
    return options.format === "pcm" ? bytes : pcmToWav(bytes);
  }
  throw new Error(`未实现的 语音协议 ${api}`);
}
