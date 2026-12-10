'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  acceptsWebp,
  createImageVariantCache,
  detectImageContentType,
} = require('../image_optimizer');

test('WebP negotiation requires an explicit acceptable media type', () => {
  assert.equal(acceptsWebp('image/avif,image/webp,image/*,*/*;q=0.8'), true);
  assert.equal(acceptsWebp('image/webp;q=0'), false);
  assert.equal(acceptsWebp('*/*'), false);
  assert.equal(acceptsWebp('image/jpeg'), false);
});

test('image MIME type is detected from bytes before an octet-stream fallback', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xdb]);
  assert.equal(detectImageContentType(jpeg, 'application/octet-stream'), 'image/jpeg');
  assert.equal(detectImageContentType(Buffer.from(''), 'application/octet-stream', 'poster.png'), 'image/png');
});

test('variant cache coalesces generation and evicts old buffers within its bound', async () => {
  const cache = createImageVariantCache({ maxBytes: 8, maxEntryBytes: 8 });
  let creations = 0;
  const makeEntry = async () => {
    creations += 1;
    await Promise.resolve();
    return { buffer: Buffer.from('1234'), contentType: 'image/webp' };
  };
  const [first, second] = await Promise.all([
    cache.getOrCreate('first', makeEntry),
    cache.getOrCreate('first', makeEntry),
  ]);
  assert.equal(creations, 1);
  assert.strictEqual(first, second);

  cache.set('second', { buffer: Buffer.from('5678'), contentType: 'image/webp' });
  cache.set('third', { buffer: Buffer.from('abcd'), contentType: 'image/webp' });
  assert.equal(cache.get('first'), null);
  assert.equal(cache.get('second').buffer.toString(), '5678');
  assert.equal(cache.get('third').buffer.toString(), 'abcd');
});
