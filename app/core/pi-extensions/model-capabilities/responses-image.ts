import type { AdapterHttp } from './media-adapters.ts';
import type { GeneratedAsset, ImageRequestOptions, ResolvedCapabilityModel } from './index.ts';
import { readMediaUsage } from '../../media-usage.ts';

export async function requestResponsesImage(http: AdapterHttp, resolved: ResolvedCapabilityModel, options: ImageRequestOptions): Promise<GeneratedAsset> {
  const references = await http.references(options.inputImages);
  const tool: Record<string, unknown> = { type: 'image_generation', action: references.length ? 'edit' : 'generate' };
  const fields = { size: 'size', quality: 'quality', format: 'output_format', background: 'background', outputCompression: 'output_compression' };
  for (const [key, field] of Object.entries(fields)) if (options[key as keyof ImageRequestOptions] !== undefined) tool[field] = options[key as keyof ImageRequestOptions];
  for (const key of ['model', 'input_fidelity', 'moderation']) if (options.nativeParameters?.[key] !== undefined) tool[key] = options.nativeParameters[key];
  const payload = await http.json('/responses', {
    model: resolved.model.id, store: false, stream: false,
    input: [{ role: 'user', content: [{ type: 'input_text', text: options.prompt }, ...references.map(image_url => ({ type: 'input_image', image_url }))] }],
    tools: [tool], tool_choice: { type: 'image_generation' }
  }) as { usage?: unknown; status?: string; error?: unknown; incomplete_details?: unknown; output?: { type?: string; status?: string; result?: string; output_format?: string }[] };
  if (payload.error || ['failed', 'incomplete'].includes(payload.status ?? '')) throw new Error(`Responses 图片生成失败：${JSON.stringify(payload.error ?? payload.incomplete_details ?? payload)}`);
  const calls = (payload.output ?? []).filter(item => item.type === 'image_generation_call');
  if (calls.some(item => item.status && item.status !== 'completed')) throw new Error('Responses 图片工具未完成；请检查返回状态，不会自动重试');
  const results = calls.filter(item => typeof item.result === 'string' && item.result);
  if (!results.length) throw new Error('Responses 没有返回 image_generation_call 图片结果；请确认聊天模型支持图片工具');
  const assets = await Promise.all(results.map(item => http.asset({ b64_json: item.result }, item.output_format ?? options.format ?? 'png')));
  const usage = readMediaUsage(payload.usage);
  return { ...assets[0]!, ...(usage ? { usage } : {}), ...(assets.length > 1 ? { additionalAssets: assets.slice(1) } : {}) };
}
