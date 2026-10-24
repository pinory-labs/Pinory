import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function register({ context: { pinory } }) {
  const config = pinory.extensions.readConfigState(pinory.cwd, pinory.extensionId).effective;
  if (config.prompt) await pinory.background.schedule({ serviceId: 'work', planId: 'once', payload: { text: config.prompt } });
  else await pinory.background.cancel({ serviceId: 'work', planId: 'once' });
}

export async function run({ context: { pinory }, body, signal }) {
  signal?.throwIfAborted();
  if (body.continuation) {
    // Store the bounded final receipt against the original execution identity.
    // Retrying this finalizer replaces the same result instead of another run.
    const lease = await pinory.locks.acquire('result', { signal });
    try {
      await mkdir(pinory.data.default, { recursive: true });
      const file = join(pinory.data.default, 'result.json');
      const temporary = `${file}.${body.executionId}.tmp`;
      await writeFile(temporary, JSON.stringify(body.continuation));
      await rename(temporary, file);
    } finally { await pinory.locks.release(lease); }
    return {};
  }
  const text = body.payload?.text;
  if (typeof text !== 'string' || !text.trim()) return {};
  const work = await pinory.agent.start({
    text, session: { mode: 'temporary' }, tools: false, output: 'final',
    background: { stepId: 'reply', state: { businessId: 'one' } }
  });
  return { waitFor: { requestId: work.id } };
}
