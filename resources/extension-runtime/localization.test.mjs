import assert from 'node:assert/strict';
import test from 'node:test';
import { appTranslations, canonicalLocale, createLocaleText, parseLocaleCatalog, prepareLocaleSupplement, selectExtensionLocale } from './localization.mjs';

const catalog=(language,messages,sourceVersion='1')=>JSON.stringify({language,sourceVersion,messages});
const defaults=parseLocaleCatalog(catalog('zh-CN',{title:'标题',draft:'草稿',items:{other:'{count} 项'}}));
const parse=(language,messages,sourceVersion)=>parseLocaleCatalog(catalog(language,messages,sourceVersion),{
  language,defaults:defaults.messages,sourceVersion:defaults.sourceVersion,
});

test('built-in apps keep the host language for content and fall back per key to English', () => {
  const app = appTranslations({
    en: { language: 'en', sourceVersion: '1', messages: { title: 'Files', action: 'Open' } },
    de: { language: 'de', sourceVersion: '1', messages: { title: 'Dateien' } },
  });
  assert.equal(app.language('de-AT'), 'de-AT');
  assert.equal(app.textFor('de-AT')('title'), 'Dateien');
  assert.equal(app.textFor('de-AT')('action'), 'Open');
  assert.equal(app.textFor('fr')('title'), 'Files');
});

test('an extension can follow the host, run standalone or select its own locale',()=>{
  assert.equal(canonicalLocale('../../privileged'),undefined);
  assert.equal(selectExtensionLocale({preference:'system',hostLocale:'en-GB',browserLocale:'fr',defaultLocale:'zh-CN'}),'en-GB');
  assert.equal(selectExtensionLocale({preference:'ja',hostLocale:'en',defaultLocale:'zh-CN'}),'ja');
  assert.equal(selectExtensionLocale({browserLocale:'fr-ca',defaultLocale:'zh-CN'}),'fr-CA');
  assert.equal(selectExtensionLocale({browserLocale:'../../other',defaultLocale:'zh-CN'}),'zh-CN');
});

test('trusted package translations take precedence and a supplement fills missing keys',()=>{
  const packaged={en:parse('en',{title:'Title',items:{one:'{count} item',other:'{count} items'}})};
  const supplements={en:parse('en',{title:'Ignored title',draft:'Draft'})};
  const english=createLocaleText({locale:'en-GB',defaults,packaged,supplements});
  assert.deepEqual([english('title'),english('draft'),english('items',{count:1}),english('items',{count:2})],
    ['Title','Draft','1 item','2 items']);
  assert.equal(createLocaleText({locale:'ja',defaults,packaged,supplements})('title'),'标题');
  assert.equal(createLocaleText({locale:'en',defaults,packaged})('draft'),'草稿');
});

test('catalogs reject markup, obsolete sources, unrecognized keys and changed placeholders',()=>{
  for(const fn of [
    ()=>parse('en',{title:'<script>alert(1)</script>'}),
    ()=>parse('en',{title:'Obsolete'},'old'),
    ()=>parse('en',{extra:'Unexpected'}),
    ()=>parse('en',{items:{other:'{total} items'}}),
    ()=>parseLocaleCatalog('not JSON'),
  ])assert.throws(fn);
});

test('explicit supplement requests only missing static keys and merge validated output',()=>{
  const packaged=parse('en',{title:'Title'});
  const supplement=parse('en',{draft:'Draft'});
  const request=prepareLocaleSupplement({language:'en',defaults,packaged,supplement});
  assert.deepEqual(JSON.parse(request.prompt),{target:'en',source:{language:'zh-CN',messages:{items:{other:'{count} 项'}}}});
  for (const output of ['{}', '{"title":"overwrite"}', '{"items":"{count} items"}', '{"items":{"other":"{total} items"}}', '{"items":{"other":"<img> {count}"}}'])
    assert.throws(()=>request.accept(output));
  const completed=request.accept('{"items":{"one":"{count} item","other":"{count} items"}}');
  assert.deepEqual({...completed.messages},{draft:'Draft',items:{one:'{count} item',other:'{count} items'}});
  assert.equal(prepareLocaleSupplement({language:'en',defaults,packaged,supplement:completed}),undefined);
  assert.equal(prepareLocaleSupplement({language:'zh-CN',defaults}),undefined);
  const many = parseLocaleCatalog(catalog('en',Object.fromEntries(Array.from({length:40},(_,n)=>['key'+n,'label '+n]))));
  assert.equal(Object.keys(JSON.parse(prepareLocaleSupplement({language:'fr',defaults:many}).prompt).source.messages).length,32);
});
