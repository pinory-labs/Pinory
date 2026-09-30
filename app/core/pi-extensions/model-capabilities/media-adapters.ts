import { falImageModel, falVideoFamily, kreaImages, openRouterVideoCapabilities } from "../../../shared/provider-capabilities.ts";
import { openRouterVideoCatalog } from "../../../shared/provider-media-catalog.ts";
import { validateGenerationParameters } from "../../../shared/media-capabilities.ts";
import type { GeneratedAsset, ImageRequestOptions, VideoRequestOptions, ResolvedCapabilityModel, ReferenceImage } from "./index.ts";

export type AdapterHttp = {
  json(path: string, body?: Record<string, unknown>, headers?: Record<string, string>): Promise<unknown>;
  binary(path: string, init?: RequestInit): Promise<Buffer>;
  asset(payload: unknown, extension: string): Promise<GeneratedAsset>;
  references(images: ReferenceImage[]): Promise<string[]>;
  pause(ms: number): Promise<void>;
};
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const imagePart = (url: string) => ({ type: "image_url", image_url: { url } });
const pick = (value: Record<string, unknown>, allowed: string[]) => Object.fromEntries(Object.entries(value).filter(([key, value]) => allowed.includes(key) && value !== undefined));

async function images(http: AdapterHttp, payload: unknown, extension = "png"): Promise<GeneratedAsset> {
  const body = record(payload);
  const entries = Array.isArray(body.data) ? body.data : Array.isArray(body.images) ? body.images : [payload];
  const assets: GeneratedAsset[] = [];
  for (const entry of entries) assets.push(await http.asset(entry, extension));
  if (!assets.length) throw new Error("图片生成接口没有返回图片");
  return { ...assets[0]!, ...(assets.length > 1 ? { additionalAssets: assets.slice(1) } : {}) };
}

async function optionalUpscale(original: GeneratedAsset, run: () => Promise<GeneratedAsset>): Promise<GeneratedAsset> {
  try { return await run(); }
  catch (error) {
    if ((error as Error).name === "AbortError" || (error as Error).name === "CapabilityRequestTimeoutError") throw error;
    return { ...original, warnings: [...(original.warnings ?? []), `图片放大失败，已保留原图：${(error as Error).message ?? String(error)}`] };
  }
}

async function poll(http: AdapterHttp, path: string): Promise<unknown> {
  for (;;) {
    const body = await http.json(path);
    const data = record(body);
    const status = text(data.status).toLowerCase();
    if (["failed", "error", "expired", "cancelled", "canceled"].includes(status)) throw new Error(`生成任务${status}：${JSON.stringify(data.error ?? data.result ?? data)}`);
    if (["completed", "succeeded", "done"].includes(status) || data.completed_at) return body;
    await http.pause(2000);
  }
}

function queueUrl(value: unknown, resolved: ResolvedCapabilityModel): string {
  const url = new URL(text(value), `${resolved.baseUrl}/`);
  if (url.origin !== new URL(resolved.baseUrl).origin) throw new Error("FAL 任务查询 URL 与配置的服务地址不一致");
  return url.href;
}

async function fal(http: AdapterHttp, resolved: ResolvedCapabilityModel, endpoint: string, payload: Record<string, unknown>): Promise<unknown> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(endpoint) || endpoint.includes("..")) throw new Error("FAL 模型接口路径无效");
  const submit = record(await http.json(`/${endpoint}`, payload));
  const statusUrl = queueUrl(submit.status_url, resolved);
  const responseUrl = queueUrl(submit.response_url, resolved);
  if (!text(submit.status_url) || !text(submit.response_url)) throw new Error("FAL 创建响应缺少 status_url / response_url；请勿重复提交");
  await poll(http, statusUrl);
  return http.json(responseUrl);
}

export async function requestProviderImage(http: AdapterHttp, resolved: ResolvedCapabilityModel, options: ImageRequestOptions): Promise<GeneratedAsset> {
  const refs = await http.references(options.inputImages);
  const { api, id } = resolved.model;
  if (api === "xai-images") {
    const body: Record<string, unknown> = { model: id, prompt: options.prompt };
    if (refs.length) {
      const inputs = refs.map(url => ({ url, type: "image_url" }));
      Object.assign(body, refs.length === 1 ? { image: inputs[0] } : { images: inputs });
    } else Object.assign(body, { aspect_ratio: options.aspectRatio ?? "1:1", resolution: options.size ?? "1k" });
    return images(http, await http.json(refs.length ? "/images/edits" : "/images/generations", body));
  }
  if (api === "openrouter-image-chat") {
    const payload = record(await http.json("/chat/completions", { model: id, modalities: ["image", "text"],
      messages: [{ role: "user", content: [{ type: "text", text: options.prompt }, ...refs.map(imagePart)] }],
      image_config: { aspect_ratio: options.aspectRatio ?? "1:1" } }));
    const outputs = (Array.isArray(payload.choices) ? payload.choices : []).flatMap(choice => {
      const output = record(record(choice).message).images;
      return Array.isArray(output) ? output.map(item => record(record(item).image_url).url) : [];
    });
    return images(http, { data: outputs });
  }
  if (api === "openrouter-images") {
    const body: Record<string, unknown> = { model: id, prompt: options.prompt };
    const fields = { size: "resolution", aspectRatio: "aspect_ratio", quality: "quality", format: "output_format", background: "background", outputCompression: "output_compression", seed: "seed", count: "n" };
    for (const [key, field] of Object.entries(fields)) if (options[key as keyof ImageRequestOptions] !== undefined) body[field] = options[key as keyof ImageRequestOptions];
    if (refs.length) body.input_references = refs.map(imagePart);
    return images(http, await http.json("/images/generations", body), options.format);
  }
  if (api === "fal-images") {
    const entry = falImageModel(id);
    if (!entry) throw new Error(`FAL 图片目录没有模型 ${id}；请使用目录中的接口 ID`);
    if (refs.length && !entry.edit_endpoint) throw new Error("当前 FAL 图片模型不支持编辑");
    const allowed = refs.length ? entry.edit_supports ?? [] : entry.supports;
    const body: Record<string, unknown> = { ...entry.defaults, prompt: options.prompt };
    const fields = { quality: "quality", format: "output_format", background: "background", outputCompression: "output_compression", seed: "seed", count: "num_images", creativity: "creativity" };
    for (const [key, field] of Object.entries(fields)) if (options[key as keyof ImageRequestOptions] !== undefined) body[field] = options[key as keyof ImageRequestOptions];
    if (entry.size_style === "aspect_ratio") {
      body.aspect_ratio = options.aspectRatio ?? entry.sizes.landscape;
      if (options.size) body.resolution = options.size;
    } else body.image_size = options.size ? Object.values(entry.sizes).find(value => typeof value === "object" && `${value.width}x${value.height}` === options.size) ?? options.size : entry.sizes.landscape;
    Object.assign(body, options.nativeParameters);
    if (refs.length) body[entry.edit_image_param ?? "image_urls"] = entry.edit_image_param ? refs[0] : refs;
    const result = await fal(http, resolved, refs.length ? entry.edit_endpoint! : id, pick(body, [...allowed, "prompt"]));
    let asset = await images(http, result, options.format);
    if (options.upscale) {
      const entries = [asset, ...(asset.additionalAssets ?? [])];
      const upgraded: GeneratedAsset[] = [];
      for (const entry of entries) {
        upgraded.push(await optionalUpscale(entry, async () => {
          const enhanced = await fal(http, resolved, "fal-ai/clarity-upscaler", { image_url: entry.sourceUrl ?? `data:${entry.mimeType};base64,${entry.bytes.toString("base64")}`,
            upscale_factor: 2, enable_safety_checker: false, prompt: `masterpiece, best quality, highres, ${options.prompt}`,
            negative_prompt: "(worst quality, low quality, normal quality:2)", creativity: 0.35, resemblance: 0.6, guidance_scale: 4, num_inference_steps: 18 });
          return http.asset(record(enhanced).image ?? enhanced, options.format ?? "png");
        }));
      }
      asset = { ...upgraded[0]!, additionalAssets: upgraded.slice(1), warnings: upgraded.flatMap(entry => entry.warnings ?? []) };
    }
    return asset;
  }
  if (api === "krea-images") {
    const entry = kreaImages[id];
    if (!entry) throw new Error(`Krea 目录没有模型 ${id}`);
    const body: Record<string, unknown> = { prompt: options.prompt, aspect_ratio: options.aspectRatio ?? "16:9", resolution: "1K", creativity: options.creativity ?? "medium" };
    if (options.seed !== undefined) body.seed = options.seed;
    if (refs.length) body.image_style_references = refs.map(url => ({ url, strength: 0.6 }));
    if (options.nativeParameters?.styles) {
      if (!Array.isArray(options.nativeParameters.styles)) throw new Error("Krea styles 必须是数组");
      body.styles = options.nativeParameters.styles;
    }
    if (options.nativeParameters?.moodboards) {
      if (!Array.isArray(options.nativeParameters.moodboards)) throw new Error("Krea moodboards 必须是数组");
      body.moodboards = options.nativeParameters.moodboards.slice(0, 1);
    }
    const job = record(await http.json(`/generate/image/krea/krea-2/${entry.path}`, body));
    if (!text(job.job_id)) throw new Error("Krea 创建响应缺少 job_id；请勿重复提交");
    const completed = record(await poll(http, `/jobs/${encodeURIComponent(text(job.job_id))}`));
    const result = record(completed.result);
    const url = Array.isArray(result.urls) ? result.urls[0] : result.url;
    let asset = await http.asset({ url }, "png");
    if (options.upscale) {
      asset = await optionalUpscale(asset, async () => {
        const enhanced = record(await http.json("/generate/enhance/krea/enhance", { image_url: url, image_scaling_factor: 2, prompt: options.prompt }));
        if (!text(enhanced.job_id)) throw new Error("Krea Enhance 创建响应缺少 job_id");
        const output = record(record(await poll(http, `/jobs/${encodeURIComponent(text(enhanced.job_id))}`)).result);
        return http.asset({ url: Array.isArray(output.urls) ? output.urls[0] : output.url }, "png");
      });
    }
    return asset;
  }
  throw new Error(`未实现的 图片协议 ${api}`);
}

export async function requestProviderVideo(http: AdapterHttp, resolved: ResolvedCapabilityModel, options: VideoRequestOptions): Promise<GeneratedAsset> {
  const { api, id } = resolved.model;
  const refs = await http.references(options.inputImages);
  const frames = await http.references([options.firstFrame, options.lastFrame].filter((image): image is ReferenceImage => Boolean(image)));
  if (api === "fal-videos") {
    const entry = falVideoFamily(id);
    if (!entry) throw new Error(`FAL 视频目录没有模型 ${id}`);
    const image = frames[0] ?? refs[0];
    const body: Record<string, unknown> = { prompt: options.prompt, ...entry.static_payload };
    if (image) body[entry.image_param_key ?? "image_url"] = image;
    if (options.size) body.resolution = entry.resolution_aliases?.[options.size.toLowerCase()] ?? options.size;
    if (options.aspectRatio) body.aspect_ratio = options.aspectRatio;
    if (options.durationSeconds !== undefined) {
      const cap = entry.duration_cap_by_resolution?.[String(body.resolution)];
      const duration = cap === undefined ? options.durationSeconds : Math.min(cap, options.durationSeconds);
      body.duration = entry.duration_int ? duration : `${duration}${entry.duration_suffix ?? ""}`;
    }
    if (options.seed !== undefined && entry.seed) body.seed = options.seed;
    if (options.negativePrompt && entry.negative) body.negative_prompt = options.negativePrompt;
    if (options.audio !== undefined && entry.audio) body[entry.audio_param_key ?? "generate_audio"] = options.audio;
    if (image) for (const key of entry.image_drop_keys ?? []) delete body[key];
    const endpoint = image ? entry.image_endpoint : entry.text_endpoint;
    if (!endpoint) throw new Error("当前 FAL 视频模型不支持文字生成");
    return http.asset(await fal(http, resolved, endpoint, body), "mp4");
  }
  const body: Record<string, unknown> = { model: id, prompt: options.prompt };
  if (api === "openai-videos-json") {
    if (options.size) body.size = options.size;
    if (options.durationSeconds !== undefined) body.seconds = String(options.durationSeconds);
    if (options.aspectRatio) body.aspect_ratio = options.aspectRatio;
    if (options.negativePrompt) body.negative_prompt = options.negativePrompt;
    if (options.seed !== undefined) body.seed = options.seed;
    if (frames[0] ?? refs[0]) body.image_url = frames[0] ?? refs[0];
  } else {
    if (options.size) body.resolution = options.size;
    if (options.aspectRatio) body.aspect_ratio = options.aspectRatio;
    if (options.durationSeconds !== undefined) body.duration = options.durationSeconds;
  }
  if (api === "openrouter-videos") {
    // Refresh the provider model limits; a failed read uses the checked-in offline snapshot.
    const known = resolved.model.catalog;
    const entry: Record<string, unknown> = known ? {
      supported_resolutions: known.parameters?.size && known.parameters.size.values,
      supported_aspect_ratios: known.parameters?.aspectRatio && known.parameters.aspectRatio.values,
      supported_durations: known.parameters?.durationSeconds && known.parameters.durationSeconds.values,
      supported_frame_images: known.frameImages ?? [], generate_audio: Boolean(known.parameters?.audio), seed: Boolean(known.parameters?.seed)
    } : openRouterVideoCatalog.find(entry => entry.id === id) ?? {};
    const rules = openRouterVideoCapabilities(entry);
    const requested = Object.fromEntries(Object.entries(options).filter(([key]) => ["size", "aspectRatio", "durationSeconds"].includes(key)));
    const adapted = validateGenerationParameters({ ...resolved.model, catalog: rules }, requested);
    if (adapted.size) body.resolution = adapted.size;
    if (adapted.aspectRatio) body.aspect_ratio = adapted.aspectRatio;
    if (adapted.durationSeconds !== undefined) body.duration = adapted.durationSeconds;
    const allowedFrames = Array.isArray(entry.supported_frame_images) ? entry.supported_frame_images : [];
    if (options.firstFrame && !allowedFrames.includes("first_frame")) throw new Error("当前 OpenRouter 视频模型未声明首帧支持");
    if (options.lastFrame && !allowedFrames.includes("last_frame")) throw new Error("当前 OpenRouter 视频模型未声明尾帧支持");
    if (frames.length) body.frame_images = frames.map((url, index) => ({ ...imagePart(url), frame_type: options.firstFrame && index === 0 ? "first_frame" : "last_frame" }));
    if (refs.length) body.input_references = refs.map(imagePart);
    if (options.audio !== undefined && entry.generate_audio) body.generate_audio = options.audio;
    if (options.seed !== undefined && entry.seed) body.seed = options.seed;
  }
  if (api === "xai-videos") {
    if (refs.length && id !== "grok-imagine-video") throw new Error("xAI 参考图生成视频要求 grok-imagine-video；请显式选择该模型");
    if (refs.length) { body.reference_images = refs; if (typeof body.duration === "number") body.duration = Math.min(10, body.duration); }
    if (frames[0]) body.image = { url: frames[0] };
    body.duration ??= 8; body.aspect_ratio ??= "16:9"; body.resolution ??= "720p";
  }
  const created = record(await http.json(api === "xai-videos" ? "/videos/generations" : "/videos", body));
  const jobId = text(api === "xai-videos" ? created.request_id : created.id);
  if (!jobId) throw new Error("视频创建响应缺少任务 ID；请勿重复提交");
  const path = `/videos/${encodeURIComponent(jobId)}`;
  const output = await poll(http, path);
  if (api === "openrouter-videos") return { bytes: await http.binary(`${path}/content`), extension: "mp4", mimeType: "video/mp4" };
  if (api === "openai-videos-json" && !record(output).video && !record(output).url) return { bytes: await http.binary(`${path}/content`), extension: "mp4", mimeType: "video/mp4" };
  return http.asset(output, "mp4");
}
