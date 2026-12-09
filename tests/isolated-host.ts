import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

// Import before application modules: paths.ts resolves these once, at load time.
const home = mkdtempSync(join(tmpdir(), 'pinory-test-host-'));
process.env.PINORY_HOME = home;
process.env.PINORY_CACHE_DIR = join(home, 'cache');
process.env.PINORY_RUNTIME_HOME = join(home, 'runtime-home');
after(async () => {
  (await import('../app/core/agent-state.ts')).closeAgentStates();
  (await import('../app/core/control-plane/index.ts')).closeControlPlane();
  rmSync(home, {recursive: true, force: true, maxRetries: 5});
});
