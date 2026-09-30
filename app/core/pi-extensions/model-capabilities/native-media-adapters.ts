import type { AdapterHttp } from './media-adapters.ts';
import type { GeneratedAsset, ImageRequestOptions, VideoRequestOptions, ResolvedCapabilityModel } from './index.ts';
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === 'string' ? value : '';
function check(body: Record<string, unknown>): void {
  if (body.error || body.code) throw new Error(`生成接口失败：${JSON.stringify(body.error ?? body)}`);
}
async function outputImages(http: AdapterHttp, entries: unknown[], extension = 'png'): Promise<GeneratedAsset> {
  if (!entries.length) throw new Error('图片接口没有返回结果');
  const assets: GeneratedAsset[] = [];
  for (const entry of entries) assets.push(await http.asset(entry, extension));
  return { ...assets[0]!, ...(assets.length > 1 ? { additionalAssets: assets.slice(1) } : {}) };
}
async function dashscopeTask(http: AdapterHttp, task: Record<string, unknown>): Promise<Record<string, unknown>> {
  check(task);
  const id = text(record(task.output).task_id);
  if (!id) throw new Error('百炼创建响应缺少 task_id；不会重复提交');
  for (;;) {
    const body = record(await http.json(`/tasks/${encodeURIComponent(id)}`)); check(body);
    const output = record(body.output);
    if (output.task_status === 'SUCCEEDED') return output;
    if (['FAILED', 'CANCELED', 'CANCELLED', 'UNKNOWN'].includes(text(output.task_status))) throw new Error(`百炼任务失败：${JSON.stringify(output)}`);
    await http.pause(2000);
  }
}
export async function requestNativeImage(http: AdapterHttp, resolved: ResolvedCapabilityModel, options: ImageRequestOptions): Promise<GeneratedAsset> {
  const { api, id } = resolved.model;
  const references = await http.references(options.inputImages);
  const native = options.nativeParameters ?? {};
  if (api === 'dashscope-images' || api === 'dashscope-images-async') {
    const parameters: Record<string, unknown> = { ...native };
    if (options.size) parameters.size = options.size.replace('x', '*');
    if (options.count !== undefined) parameters.n = options.count;
    if (options.seed !== undefined) parameters.seed = options.seed;
    if (options.negativePrompt) parameters.negative_prompt = options.negativePrompt;
    if (api === 'dashscope-images-async') {
      const task = record(await http.json('/services/aigc/text2image/image-synthesis', { model: id, input: { prompt: options.prompt }, parameters }, { 'X-DashScope-Async': 'enable' }));
      const output = await dashscopeTask(http, task);
      return outputImages(http, Array.isArray(output.results) ? output.results : []);
    }
    const body = record(await http.json('/services/aigc/multimodal-generation/generation', { model: id,
      input: { messages: [{ role: 'user', content: [...references.map(image => ({ image })), { text: options.prompt }] }] }, parameters }));
    check(body);
    const output = record(body.output);
    // Some declared models return an async task from this same multimodal route.
    if (output.task_id) {
      const result = await dashscopeTask(http, body);
      return outputImages(http, Array.isArray(result.results) ? result.results : []);
    }
    const entries = (Array.isArray(output.choices) ? output.choices : []).flatMap(choice => {
      const content = record(record(choice).message).content;
      return Array.isArray(content) ? content.map(item => record(item).image).filter(Boolean) : [];
    });
    return outputImages(http, entries);
  }
  const body: Record<string, unknown> = { model: id, prompt: options.prompt, ...native };
  if (options.size) body.size = options.size;
  if (api === 'volcengine-images') {
    Object.assign(body, { response_format: 'url', stream: false });
    if (references.length) body.image = references.length === 1 ? references[0] : references;
    if (options.seed !== undefined) body.seed = options.seed;
  }
  const response = record(await http.json('/images/generations', body)); check(response);
  return outputImages(http, Array.isArray(response.data) ? response.data : []);
}
export async function requestNativeVideo(http: AdapterHttp, resolved: ResolvedCapabilityModel, options: VideoRequestOptions): Promise<GeneratedAsset> {
  const { api, id } = resolved.model;
  const first = options.firstFrame ? (await http.references([options.firstFrame]))[0] : undefined;
  const last = options.lastFrame ? (await http.references([options.lastFrame]))[0] : undefined;
  const references = await http.references(options.inputImages);
  const native = options.nativeParameters ?? {};
  if (api === 'dashscope-videos') {
    const input: Record<string, unknown> = { prompt: options.prompt };
    if (first) input.img_url = first;
    if (options.negativePrompt) input.negative_prompt = options.negativePrompt;
    const parameters: Record<string, unknown> = { ...native };
    if (options.size) parameters[first ? 'resolution' : 'size'] = options.size.replace('x', '*');
    if (options.durationSeconds !== undefined) parameters.duration = options.durationSeconds;
    if (options.seed !== undefined) parameters.seed = options.seed;
    if (options.audio !== undefined) parameters.audio = options.audio;
    const output = await dashscopeTask(http, record(await http.json('/services/aigc/video-generation/video-synthesis', { model: id, input, parameters }, { 'X-DashScope-Async': 'enable' })));
    if (!output.video_url) throw new Error('百炼任务成功但没有返回 video_url');
    return http.asset({ url: output.video_url }, 'mp4');
  }
  const body: Record<string, unknown> = { model: id, ...native };
  let create: string, result: (taskId: string) => string;
  if (api === 'volcengine-videos') {
    body.content = [{ type: 'text', text: options.prompt },
      ...(first ? [{ type: 'image_url', image_url: { url: first }, role: 'first_frame' }] : []),
      ...(last ? [{ type: 'image_url', image_url: { url: last }, role: 'last_frame' }] : []),
      ...references.map(url => ({ type: 'image_url', image_url: { url }, role: 'reference_image' }))];
    if (options.size) body.resolution = options.size;
    if (options.aspectRatio) body.ratio = options.aspectRatio;
    if (options.durationSeconds !== undefined) body.duration = options.durationSeconds;
    if (options.seed !== undefined) body.seed = options.seed;
    if (options.audio !== undefined) body.generate_audio = options.audio;
    create = '/contents/generations/tasks'; result = taskId => `/contents/generations/tasks/${taskId}`;
  } else {
    body.prompt = options.prompt;
    if (first) body.image_url = first;
    if (options.size) body.size = options.size;
    if (options.quality) body.quality = options.quality;
    if (options.durationSeconds !== undefined) body.duration = options.durationSeconds;
    if (options.audio !== undefined) body.with_audio = options.audio;
    create = '/videos/generations'; result = taskId => `/async-result/${taskId}`;
  }
  const submitted = record(await http.json(create, body)); check(submitted);
  const taskId = text(submitted.id);
  if (!taskId) throw new Error('视频创建响应缺少 id；不会重复提交');
  for (;;) {
    const task = record(await http.json(result(encodeURIComponent(taskId)))); check(task);
    const status = text(task.status ?? task.task_status).toLowerCase();
    if (['failed', 'fail', 'cancelled', 'canceled', 'expired'].includes(status)) throw new Error(`视频任务失败：${JSON.stringify(task)}`);
    if (['succeeded', 'success', 'completed'].includes(status)) {
      const output = Array.isArray(task.video_result) ? record(task.video_result[0]) : record(task.content);
      const url = output.url ?? output.video_url;
      if (!url) throw new Error('视频任务成功但没有返回下载地址');
      return http.asset({ url }, 'mp4');
    }
    await http.pause(2000);
  }
}
