'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createMainPageInfoCache } = require('../main_page_info_cache');

function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}

test('coalesces concurrent reads and returns isolated top-level documents', async () => {
  const cache = createMainPageInfoCache();
  let reads = 0;
  const loader = async () => {
    reads += 1;
    return { schoolSettings: { schoolName: 'Example' } };
  };

  const [first, second] = await Promise.all([cache.get(loader), cache.get(loader)]);
  assert.equal(reads, 1);
  first.updatedAt = 'changed by caller';
  assert.notEqual((await cache.get(loader)).updatedAt, 'changed by caller');
  assert.equal(second.schoolSettings.schoolName, 'Example');
});

test('expires cached reads and caches an empty result until invalidated', async () => {
  let now = 100;
  let reads = 0;
  const cache = createMainPageInfoCache({ ttlMs: 50, now: () => now });
  const loader = async () => {
    reads += 1;
    return null;
  };

  assert.equal(await cache.get(loader), null);
  assert.equal(await cache.get(loader), null);
  assert.equal(reads, 1);
  now += 51;
  assert.equal(await cache.get(loader), null);
  assert.equal(reads, 2);
  cache.invalidate();
  assert.equal(await cache.get(loader), null);
  assert.equal(reads, 3);
});

test('invalidation prevents an in-flight stale read from repopulating the cache', async () => {
  const cache = createMainPageInfoCache();
  const oldRead = deferred();
  const oldResult = cache.get(() => oldRead.promise);

  cache.invalidate();
  assert.deepEqual(await cache.get(async () => ({ value: 'fresh' })), { value: 'fresh' });
  oldRead.resolve({ value: 'stale' });
  assert.deepEqual(await oldResult, { value: 'stale' });
  assert.deepEqual(await cache.get(async () => ({ value: 'unexpected' })), { value: 'fresh' });
});

test('failed reads are not cached', async () => {
  const cache = createMainPageInfoCache();
  await assert.rejects(cache.get(async () => { throw new Error('database unavailable'); }), /database unavailable/);
  assert.deepEqual(await cache.get(async () => ({ value: 'recovered' })), { value: 'recovered' });
});
