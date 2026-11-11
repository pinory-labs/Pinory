import assert from "node:assert/strict";
import test from "node:test";
import { aggregateCacheStatus, aggregateCacheCoverage, cacheStatus, formatCacheRate, providerReportsCache, sessionCacheStatus } from "./cache-usage.ts";

test("recognizes explicit cache zeros across provider protocols, not normalized zeros", () => {
  for (const event of [
    { usage: { prompt_tokens_details: { cached_tokens: 0 } } },
    { usage: { prompt_cache_hit_tokens: 0 } },
    { response: { usage: { input_tokens_details: { cached_tokens: 0 } } } },
    { message: { usage: { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
    { usage: { cache_read_input_tokens: 12 } },
    { usageMetadata: { cachedContentTokenCount: 0 } }
  ]) assert.equal(providerReportsCache(Object.freeze(event)), true);
  for (const event of [null, {}, { usage: { prompt_tokens: 10 } }, { usage: { cacheRead: 0 } },
    { usage: { prompt_tokens_details: { cached_tokens: null } } },
    { usage: { prompt_cache_hit_tokens: "0" } }]) assert.equal(providerReportsCache(event), false);
});

test("distinguishes unknown, explicit zero and partial session cache rates", () => {
  const zero = { input: 100, cacheRead: 0, cacheWrite: 0 };
  const hit = { input: 20, cacheRead: 80, cacheWrite: 0 };
  assert.equal(formatCacheRate(zero), "未提供统计");
  assert.equal(formatCacheRate({ ...zero, cacheStatus: "reported" }), "0%");
  assert.equal(formatCacheRate(hit), "80%");
  assert.equal(formatCacheRate({ input: 0 }), "—");
  assert.equal(cacheStatus({ ...zero, cacheStatus: "unknown" }), "unknown");
  assert.equal(aggregateCacheStatus([zero, hit]), "partial");
  const cacheCoverage = aggregateCacheCoverage([zero, hit]);
  assert.deepEqual(cacheCoverage, {reported:1,missing:1,input:20,cacheRead:80,cacheWrite:0});
  assert.equal(formatCacheRate({ input:120,cacheRead:80,cacheStatus:"partial",cacheCoverage }), "80%");
  assert.equal(formatCacheRate({input:100,cacheCoverage:aggregateCacheCoverage([zero])}), "未提供统计");
  assert.equal(aggregateCacheStatus([{ input: 0 }, hit]), "reported");
});

test("session cache coverage uses the same entry population as Pi billing totals", () => {
  const known = { input: 10, cacheRead: 90, cacheStatus: "reported" };
  const unknown = { input: 100, cacheRead: 0 };
  const assistant = { type: "message", message: { role: "assistant", usage: known } };
  for (const entry of [
    { type: "usage", usage: unknown }, { type: "compaction", usage: unknown },
    { type: "branch_summary", usage: unknown }, { type: "message", message: { role: "toolResult", usage: unknown } }
  ]) assert.equal(sessionCacheStatus([assistant, entry]), "partial");
  assert.equal(sessionCacheStatus([assistant, { type: "message", message: { role: "user", usage: unknown } }]), "reported");
});
