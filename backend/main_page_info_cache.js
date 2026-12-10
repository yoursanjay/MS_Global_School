'use strict';

function copyDocument(document) {
  return document && typeof document === 'object' ? { ...document } : document;
}

function createMainPageInfoCache({ ttlMs = 5000, now = Date.now } = {}) {
  if (!Number.isFinite(ttlMs) || ttlMs < 0) {
    throw new RangeError('ttlMs must be a non-negative number.');
  }

  let generation = 0;
  let cachedDocument;
  let hasCachedDocument = false;
  let expiresAt = 0;
  let pendingRead;

  async function get(loader) {
    if (typeof loader !== 'function') {
      throw new TypeError('A document loader is required.');
    }

    if (hasCachedDocument && now() < expiresAt) {
      return copyDocument(cachedDocument);
    }

    const requestGeneration = generation;
    let read = pendingRead;
    if (!read || read.generation !== requestGeneration) {
      read = { generation: requestGeneration, promise: null };
      read.promise = Promise.resolve()
        .then(loader)
        .then((document) => {
          if (generation === requestGeneration) {
            cachedDocument = document;
            hasCachedDocument = true;
            expiresAt = now() + ttlMs;
          }
          return document;
        })
        .finally(() => {
          if (pendingRead === read) pendingRead = null;
        });
      pendingRead = read;
    }

    return copyDocument(await read.promise);
  }

  function invalidate() {
    generation += 1;
    cachedDocument = undefined;
    hasCachedDocument = false;
    expiresAt = 0;
    pendingRead = null;
  }

  return { get, invalidate };
}

module.exports = { createMainPageInfoCache };
