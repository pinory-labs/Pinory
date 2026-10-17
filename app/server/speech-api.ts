import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { mergeCapabilityRequestDefaults } from "../shared/capability-request-defaults.ts";
import { speechParameterRules } from "../shared/provider-capabilities.ts";
import {
  requestSpeech,
  requestTranscription,
  resolveSpeechCapabilityModel,
  validateSpeechRequestParameters
} from "../core/pi-extensions/model-capabilities/index.ts";
import { pcmToWav } from "../core/pi-extensions/model-capabilities/speech-adapters.ts";
import { HttpError, readBinaryBody, sendJson } from "./http.ts";

const maxAudioBytes = 32 * 1024 * 1024;
const maxSpeechJsonBytes = 256 * 1024;
const maxSynthesisTextLength = 10_000;

type Project = { id: string; path: string };
type SpeechAudio = { bytes: Buffer; mimeType: string };
type SpeechApiServices = {
  transcribe?: (projectPath: string, audioPath: string, options: { language: string; prompt: string; signal: AbortSignal }) => Promise<string>;
  synthesize?: (projectPath: string, text: string, signal: AbortSignal) => Promise<SpeechAudio>;
};

/** Authenticated chat speech endpoints. Recorded audio is kept in an OS temp folder
 * only for the duration of the provider request and removed on every exit path. */
export async function handleSpeechApi(options: {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  findProject: (id: string) => Project | undefined;
  services?: SpeechApiServices;
}): Promise<boolean> {
  const { request, response, url } = options;
  const operation = url.pathname === "/api/speech/transcribe" ? "transcribe"
    : url.pathname === "/api/speech/synthesize" ? "synthesize" : null;
  if (!operation) return false;
  if (request.method !== "POST") throw new HttpError(405, "Speech operation requires POST");

  const controller = new AbortController();
  const abort = () => controller.abort();
  const abortOnClose = () => { if (!response.writableEnded) abort(); };
  request.once("aborted", abort);
  response.once("close", abortOnClose);
  let tempDirectory: string | undefined;
  try {
    if (operation === "transcribe") {
      const project = requireProject(options.findProject, url.searchParams.get("projectId") ?? "");
      const contentType = readAudioContentType(request);
      const bytes = await readBinaryBody(request, maxAudioBytes);
      if (bytes.length === 0) throw new HttpError(400, "Audio recording is empty");
      tempDirectory = mkdtempSync(join(tmpdir(), "pinory-speech-"));
      const audioPath = join(tempDirectory, `recording${audioExtension(contentType)}`);
      writeFileSync(audioPath, bytes, { flag: "wx" });
      const language = readBoundedQuery(url, "language", 64);
      const prompt = readBoundedQuery(url, "prompt", 1000);
      const text = await (options.services?.transcribe ?? transcribeWithConfiguredModel)(project.path, audioPath, {
        language, prompt, signal: controller.signal
      });
      if (controller.signal.aborted) return true;
      sendJson(response, 200, { text: text.trim() });
      return true;
    }

    const body = await readSpeechJsonBody(request);
    const project = requireProject(options.findProject, readString(body, "projectId"));
    const text = readString(body, "text").trim();
    if (!text) throw new HttpError(400, "Speech text is empty");
    if (text.length > maxSynthesisTextLength) throw new HttpError(413, `Speech text exceeds ${maxSynthesisTextLength} characters`);
    const audio = await (options.services?.synthesize ?? synthesizeWithConfiguredModel)(project.path, text, controller.signal);
    if (controller.signal.aborted) return true;
    response.writeHead(200, {
      "Content-Type": audio.mimeType,
      "Content-Length": audio.bytes.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(audio.bytes);
    return true;
  } finally {
    request.removeListener("aborted", abort);
    response.removeListener("close", abortOnClose);
    if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function transcribeWithConfiguredModel(
  projectPath: string,
  audioPath: string,
  options: { language: string; prompt: string; signal: AbortSignal }
): Promise<string> {
  const resolved = resolveSpeechCapabilityModel("speechToText", projectPath);
  const defaults = mergeCapabilityRequestDefaults(resolved.model.defaults, { language: options.language, prompt: options.prompt });
  const parameters = validateSpeechRequestParameters(resolved.model.api, defaults);
  return requestTranscription(resolved, {
    ...parameters,
    audioPath,
    language: typeof parameters.language === "string" ? parameters.language : "",
    prompt: typeof parameters.prompt === "string" ? parameters.prompt : "",
    signal: options.signal
  });
}

async function synthesizeWithConfiguredModel(projectPath: string, text: string, signal: AbortSignal): Promise<SpeechAudio> {
  const resolved = resolveSpeechCapabilityModel("textToSpeech", projectPath);
  const defaults = mergeCapabilityRequestDefaults(resolved.model.defaults, { text });
  const parameters = validateSpeechRequestParameters(resolved.model.api, defaults);
  const rules = speechParameterRules(resolved.model.api);
  const requestedFormat = typeof parameters.format === "string" ? parameters.format : "";
  const format = requestedFormat || rules.format?.defaultValue || "mp3";
  const voice = (typeof parameters.voice === "string" && parameters.voice) || rules.voice?.defaultValue || "alloy";
  let bytes = await requestSpeech(resolved, { ...parameters, text, voice, format, requestedFormat, signal });
  let responseFormat = format;
  if (format === "pcm") {
    const sampleRate = typeof parameters.sampleRate === "number" ? parameters.sampleRate : 24_000;
    bytes = pcmToWav(bytes, sampleRate);
    responseFormat = "wav";
  }
  return { bytes, mimeType: speechMimeType(responseFormat) };
}

function requireProject(findProject: (id: string) => Project | undefined, id: string): Project {
  if (!id.trim()) throw new HttpError(400, "projectId is required");
  const project = findProject(id);
  if (!project) throw new HttpError(404, "Project not found");
  return project;
}

function readAudioContentType(request: IncomingMessage): string {
  const value = request.headers["content-type"];
  const contentType = (Array.isArray(value) ? value[0] : value)?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!audioExtensions[contentType]) throw new HttpError(415, "Unsupported audio recording format");
  return contentType;
}

function audioExtension(contentType: string): string {
  return audioExtensions[contentType] ?? ".audio";
}

const audioExtensions: Record<string, string> = {
  "audio/webm": ".webm",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/aac": ".aac",
  "audio/flac": ".flac",
  "audio/3gpp": ".3gp",
  "audio/3gpp2": ".3g2"
};

function readBoundedQuery(url: URL, key: string, maximum: number): string {
  const value = url.searchParams.get(key) ?? "";
  if (value.length > maximum) throw new HttpError(400, `Invalid ${key}`);
  return value.trim();
}

async function readSpeechJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const bytes = await readBinaryBody(request, maxSpeechJsonBytes);
  let value: unknown;
  try { value = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, "")); }
  catch { throw new HttpError(400, "Invalid JSON request"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "Request must contain a JSON object");
  return value as Record<string, unknown>;
}

function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new HttpError(400, `Invalid ${key}`);
  return value;
}

function speechMimeType(format: string): string {
  switch (extname(`audio.${format}`).toLowerCase()) {
    case ".mp3": return "audio/mpeg";
    case ".opus": return "audio/ogg";
    case ".aac": return "audio/aac";
    case ".flac": return "audio/flac";
    case ".wav": return "audio/wav";
    case ".pcm": return "audio/pcm";
    default: return "application/octet-stream";
  }
}
