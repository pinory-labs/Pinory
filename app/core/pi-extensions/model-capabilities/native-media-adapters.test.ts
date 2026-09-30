import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import test from 'node:test';
import { requestImage, requestVideo, type ResolvedCapabilityModel } from './index.ts';
import { resolveMediaCapabilities } from '../../../shared/media-capabilities.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const image = `data:image/png;base64,${png.toString('base64')}`;
const video = 'data:video/mp4;base64,dmlkZW8=';
const model = (api: string, baseUrl: string, id = 'fixture-model'): ResolvedCapabilityModel => ({ key: `fixture/${id}`, baseUrl, apiKey: 'fixture-key', timeoutMs: 1000,
  model: { id, api, name: '', provider: 'fixture', baseUrl: '', apiKey: '', authHeader: false, input: ['text', 'image'], output: ['image'], dimensions: null, timeoutMs: null } });
const json = (response: ServerResponse, value: unknown) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
async function fixture(handler: (request: IncomingMessage, response: ServerResponse, body: Record<string, any>) => void, run: (origin: string) => Promise<void>) {
  const errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try { const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString(); handler(request, response, raw ? JSON.parse(raw) : {});
    } catch (error) { errors.push(error); json(response, { error: String(error) }); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  try { await run(`http://127.0.0.1:${address.port}`); assert.deepEqual(errors, []); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

test('Responses images use a host chat model and nested image tool; collect all completed results', async () => {
  await fixture((request, response, body) => {
    assert.equal(request.url, '/responses'); assert.equal(request.headers.authorization, 'Bearer fixture-key');
    assert.equal(body.model, 'host-chat-model'); assert.equal(body.stream, false); assert.equal(body.store, false);
    assert.deepEqual(body.tool_choice, { type: 'image_generation' });
    assert.deepEqual(body.tools, [{ type: 'image_generation', action: 'edit', size: '1024x1536', quality: 'high', output_format: 'png', background: 'transparent', output_compression: 0, model: 'gpt-image-1.5', input_fidelity: 'high' }]);
    assert.deepEqual(body.input[0].content[1], { type: 'input_image', image_url: image });
    json(response, { status: 'completed', output: [
      { type: 'message', content: [{ text: 'generated' }] },
      { type: 'image_generation_call', status: 'completed', result: png.toString('base64') },
      { type: 'image_generation_call', status: 'completed', result: png.toString('base64') }
    ] });
  }, async origin => {
    const output = await requestImage(model('openai-responses-images', origin, 'host-chat-model'), {
      prompt: 'edit', inputImages: [image], size: '1024x1536', quality: 'high', format: 'png', background: 'transparent', outputCompression: 0,
      nativeParameters: { model: 'gpt-image-1.5', input_fidelity: 'high' }
    });
    assert.deepEqual(output.bytes, png); assert.equal(output.additionalAssets?.length, 1);
  });
});

test('Responses textual answers and failed image calls fail clearly without resubmission', async () => {
  let calls = 0;
  await fixture((_request, response) => { calls++; json(response, { output: [{ type: 'message', content: [] }] }); }, async origin => {
    await assert.rejects(requestImage(model('openai-responses-images', origin), { prompt: 'draw', inputImages: [] }), /没有返回 image_generation_call/);
    assert.equal(calls, 1);
  });
});

test('standard Images API sends n and preserves every image in the response', async () => {
  await fixture((request, response, body) => {
    assert.equal(request.url, '/images/generations'); assert.equal(body.n, 2);
    json(response, { data: [{ b64_json: png.toString('base64') }, { b64_json: png.toString('base64') }] });
  }, async origin => {
    const asset = await requestImage(model('openai-images', origin, 'gpt-image-1.5'), { prompt: 'draw', inputImages: [], count: 2 });
    assert.equal(asset.additionalAssets?.length, 1); assert.deepEqual(asset.additionalAssets[0]!.bytes, png);
  });
});

test('domestic images preserve vendor bodies, references, zero seed, false booleans and async task routing', async () => {
  const seen: { path: string; body: Record<string, any> }[] = [];
  await fixture((request, response, body) => {
    seen.push({ path: request.url!, body });
    if (request.url === '/services/aigc/multimodal-generation/generation') {
      assert.deepEqual(body.input.messages[0].content, [{ image }, { text: 'edit' }]);
      assert.deepEqual(body.parameters, { watermark: false, size: '1024*1024', seed: 0 });
      json(response, { output: { choices: [{ message: { content: [{ image }] } }] } });
    } else if (request.url === '/services/aigc/text2image/image-synthesis') {
      assert.equal(request.headers['x-dashscope-async'], 'enable'); json(response, { output: { task_id: 'image-job' } });
    } else if (request.url === '/tasks/image-job') json(response, { output: { task_status: 'SUCCEEDED', results: [{ url: image }] } });
    else json(response, { data: [{ url: image }] });
  }, async origin => {
    await requestImage(model('dashscope-images', origin, 'qwen-image-edit-plus'), { prompt: 'edit', inputImages: [image], size: '1024x1024', seed: 0, nativeParameters: { watermark: false } });
    await requestImage(model('dashscope-images-async', origin, 'wanx2.1-t2i-turbo'), { prompt: 'draw', inputImages: [], negativePrompt: 'blur' });
    await requestImage(model('volcengine-images', origin), { prompt: 'draw', inputImages: [image], seed: 0, size: '2K', nativeParameters: { watermark: false } });
    await requestImage(model('zhipu-images', origin, 'glm-image'), { prompt: 'draw', inputImages: [], size: '1280x1280', nativeParameters: { watermark_enabled: true } });
    const ark = seen.find(item => item.body.response_format === 'url')!.body;
    assert.equal(ark.image, image); assert.equal(ark.stream, false); assert.equal(ark.seed, 0); assert.equal(ark.watermark, false);
    assert.equal(seen.at(-1)!.body.watermark_enabled, true);
    assert.equal(seen.find(item => item.path.endsWith('image-synthesis'))!.body.parameters.negative_prompt, 'blur');
    assert.deepEqual(resolveMediaCapabilities(model('zhipu-images', origin).model).operations, ['text']);
    await assert.rejects(requestImage(model('zhipu-images', origin), { prompt: 'edit', inputImages: [image] }), /未声明支持/);
  });
});

test('domestic video task APIs retain endpoint and frame roles, then download results once', async () => {
  const bodies: Record<string, any>[] = [];
  await fixture((request, response, body) => {
    if (request.method === 'POST') {
      bodies.push(body);
      if (request.url?.includes('video-synthesis')) {
        assert.equal(request.headers['x-dashscope-async'], 'enable'); json(response, { output: { task_id: 'wan-job' } });
      } else json(response, { id: request.url?.includes('contents') ? 'ark-job' : 'glm-job' });
    } else if (request.url === '/tasks/wan-job') json(response, { output: { task_status: 'SUCCEEDED', video_url: video } });
    else if (request.url === '/contents/generations/tasks/ark-job') json(response, { status: 'succeeded', content: { video_url: video } });
    else if (request.url === '/async-result/glm-job') json(response, { task_status: 'SUCCESS', video_result: [{ url: video }] });
    else throw new Error('Unexpected path ' + request.url);
  }, async origin => {
    const options = { prompt: 'animate', inputImages: [], firstFrame: image, durationSeconds: 5, audio: false, timeoutMs: 1000 };
    assert.equal((await requestVideo(model('dashscope-videos', origin, 'wan2.6-i2v'), { ...options, size: '720P', seed: 0 })).bytes.toString(), 'video');
    await requestVideo(model('volcengine-videos', origin), { ...options, lastFrame: image, inputImages: [], size: '720p', aspectRatio: '16:9', nativeParameters: { camera_fixed: false } });
    await requestVideo(model('volcengine-videos', origin), { prompt: 'reference', inputImages: [image], timeoutMs: 1000 });
    await requestVideo(model('zhipu-videos', origin, 'cogvideox-3'), { ...options, quality: 'speed', size: '1920x1080' });
    assert.equal(bodies[0]!.input.img_url, image); assert.equal(bodies[0]!.parameters.seed, 0); assert.equal(bodies[0]!.parameters.audio, false);
    assert.deepEqual(bodies[1]!.content.slice(1).map((entry: Record<string, unknown>) => entry.role), ['first_frame', 'last_frame']);
    assert.equal(bodies[1]!.generate_audio, false); assert.equal(bodies[1]!.camera_fixed, false);
    assert.equal(bodies[2]!.content[1].role, 'reference_image');
    assert.equal(bodies[3]!.image_url, image); assert.equal(bodies[3]!.with_audio, false); assert.equal(bodies[3]!.quality, 'speed');
  });
});

test('native vendor errors and a pending task consume one deadline without generating again', async () => {
  let submitted = 0;
  await fixture((request, response) => {
    if (request.method === 'POST') { submitted++; json(response, { output: { task_id: 'pending-job' } }); }
    else json(response, { output: { task_status: 'RUNNING' } });
  }, async origin => {
    await assert.rejects(requestVideo(model('dashscope-videos', origin), { prompt: 'draw', inputImages: [], timeoutMs: 80 }), /超时|timeout/i);
    assert.equal(submitted, 1);
  });
  await fixture((_request, response) => json(response, { code: 'InvalidParameter', message: 'unsupported size' }), async origin => {
    await assert.rejects(requestImage(model('dashscope-images', origin), { prompt: 'draw', inputImages: [] }), /InvalidParameter.*unsupported size/);
  });
});
