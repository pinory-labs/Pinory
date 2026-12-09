import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { AppDirectoryPages } from '../../../resources/apps/pinory-files/runtime/directory-pages.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pinory-app-pages-'));
  const pages = new AppDirectoryPages(2, 25);
  t.after(() => { pages.close(); rmSync(root, { recursive: true, force: true }); });
  for (let i=0; i<23; i++) writeFileSync(join(root, `file-${i}.txt`), String(i));
  return { root, pages };
}

test('native App pages continue one handle with no overlap and no cursor replay', t => {
  const { root, pages } = fixture(t);
  const seen = new Set<string>(); let cursor: string | undefined;
  do {
    const page = pages.read('project', root, { cursor, limit: 7 });
    if (cursor) assert.throws(() => pages.read('project', root, { cursor, limit: 7 }), /游标/);
    for (const item of page.entries) { assert.equal(seen.has(item.name), false); seen.add(item.name); }
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.size, 23);
});

test('App native cursors bind project directory and filters, evict and invalidate handles', t => {
  const { root, pages } = fixture(t); mkdirSync(join(root, 'child'));
  const first = pages.read('project', root, { limit: 1 });
  assert.throws(() => pages.read('other', root, { cursor: first.nextCursor, limit: 1 }), /游标/);
  assert.throws(() => pages.read('project', join(root,'child'), { cursor: first.nextCursor, limit: 1 }), /游标/);
  assert.throws(() => pages.read('project', root, { cursor: first.nextCursor, limit: 1, showHidden: true }), /游标/);
  const second = pages.read('project', root, { limit: 1 });
  pages.read('project', root, { limit: 1 });
  assert.throws(() => pages.read('project', root, { cursor: first.nextCursor, limit: 1 }), /游标/);
  pages.invalidate('project');
  assert.throws(() => pages.read('project', root, { cursor: second.nextCursor, limit: 1 }), /游标/);
});

test('idle App native cursors expire without keeping the runtime alive', async t => {
  const { root, pages } = fixture(t);
  const page = pages.read('project', root, { limit: 1 });
  await new Promise(done => setTimeout(done, 60));
  assert.throws(() => pages.read('project', root, { cursor: page.nextCursor, limit: 1 }), /游标/);
});

test('folder-only pages skip files and keep their own cursor', t => {
  const { root, pages } = fixture(t);
  for (const dir of ['one', 'two', 'three', '.hidden-folder']) mkdirSync(join(root, dir));
  const first = pages.read('project', root, { limit: 1, directoriesOnly: true });
  assert.ok(first.nextCursor);
  assert.throws(() => pages.read('project', root, { cursor: first.nextCursor, limit: 1 }), /游标/);
  const rest = pages.read('project', root, { cursor: first.nextCursor, limit: 10, directoriesOnly: true });
  assert.deepEqual([...first.entries, ...rest.entries].map(item => item.name).sort(), ['one', 'three', 'two']);
  assert.equal(rest.nextCursor, undefined);
});
