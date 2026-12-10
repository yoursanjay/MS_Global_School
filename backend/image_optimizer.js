'use strict';

const path = require('node:path');

const IMAGE_TYPES_BY_EXTENSION = new Map([
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.gif', 'image/gif'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.tif', 'image/tiff'],
  ['.tiff', 'image/tiff'],
  ['.webp', 'image/webp'],
]);

function detectImageContentType(buffer, declaredType, filename) {
  if (Buffer.isBuffer(buffer)) {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      return 'image/png';
    }
    if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('ascii'))) {
      return 'image/gif';
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buffer.subarray(8, 12).toString('ascii');
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
    }
    if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
      return 'image/bmp';
    }
    if (
      buffer.length >= 4 &&
      (buffer.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00])) ||
        buffer.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])))
    ) {
      return 'image/tiff';
    }
  }

  const normalizedType = String(declaredType || '').split(';', 1)[0].trim().toLowerCase();
  if (normalizedType.startsWith('image/')) return normalizedType;
  return IMAGE_TYPES_BY_EXTENSION.get(path.extname(String(filename || '')).toLowerCase())
    || normalizedType
    || 'application/octet-stream';
}

function parseBase64Image(value) {
  if (typeof value !== 'string') return null;

  let encoded = value.trim();
  let declaredType;
  if (encoded.toLowerCase().startsWith('data:')) {
    const match = encoded.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i);
    if (!match) return null;
    declaredType = match[1];
    encoded = match[2];
  }

  encoded = encoded.replace(/\s/g, '');
  if (encoded.length < 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;

  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length === 0) return null;
  const contentType = detectImageContentType(buffer, declaredType);
  if (!contentType.startsWith('image/')) return null;
  return { buffer, contentType };
}

function acceptsWebp(acceptHeader) {
  return String(acceptHeader || '').split(',').some((entry) => {
    const [mediaType, ...parameters] = entry.trim().split(';');
    if (mediaType.toLowerCase() !== 'image/webp') return false;
    const quality = parameters
      .map((parameter) => parameter.trim().match(/^q=([0-9.]+)$/i))
      .find(Boolean);
    return !quality || Number(quality[1]) > 0;
  });
}

function createImageVariantCache({
  maxBytes = 32 * 1024 * 1024,
  maxEntryBytes = 8 * 1024 * 1024,
} = {}) {
  const entries = new Map();
  const pending = new Map();
  let cachedBytes = 0;

  function get(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function set(key, entry) {
    if (!entry || !Buffer.isBuffer(entry.buffer) || entry.buffer.length === 0) return;
    if (entry.buffer.length > maxEntryBytes || entry.buffer.length > maxBytes) return;

    const previous = entries.get(key);
    if (previous) {
      cachedBytes -= previous.buffer.length;
      entries.delete(key);
    }

    while (cachedBytes + entry.buffer.length > maxBytes && entries.size > 0) {
      const oldestKey = entries.keys().next().value;
      const oldest = entries.get(oldestKey);
      entries.delete(oldestKey);
      cachedBytes -= oldest.buffer.length;
    }

    entries.set(key, entry);
    cachedBytes += entry.buffer.length;
  }

  async function getOrCreate(key, create) {
    const existing = get(key);
    if (existing) return existing;

    let promise = pending.get(key);
    if (!promise) {
      promise = Promise.resolve()
        .then(create)
        .then((entry) => {
          set(key, entry);
          return entry;
        })
        .finally(() => pending.delete(key));
      pending.set(key, promise);
    }
    return promise;
  }

  function clear() {
    entries.clear();
    pending.clear();
    cachedBytes = 0;
  }

  return { get, set, getOrCreate, clear };
}

async function createWebpBuffer(sharp, source, { maxDimension = 1600, quality = 82 } = {}) {
  if (typeof sharp !== 'function') {
    throw new TypeError('A sharp image processor is required.');
  }
  return sharp(source, { limitInputPixels: 100_000_000 })
    .rotate()
    .resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality, effort: 4 })
    .toBuffer();
}

module.exports = {
  acceptsWebp,
  createImageVariantCache,
  createWebpBuffer,
  detectImageContentType,
  parseBase64Image,
};
