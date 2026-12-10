'use strict';

const { parseBase64Image } = require('./image_optimizer');

const DISPLAY_TEXT_FIELDS = new Set([
  'schoolName',
  'schoolQuote',
  'welcomeText',
  'runningContent',
  'name',
  'designation',
  'title',
  'description',
  'visionTitle',
  'visionDescription',
  'welcomeTitle',
  'welcomeMessage',
  'messageTitle',
  'message',
  'studentName',
  'marks',
  'achievementDescription',
  'subtitle',
  'quote',
  'sinceYear',
]);

const IMAGE_FIELDS = new Set(['photo', 'image']);
const IMAGE_REFERENCE_PATTERN =
  /^(?:https?:\/\/|data:image\/|\/(?:api\/|uploads\/)|assets\/)/i;
const PERCENT_ESCAPE_PATTERN = /%[0-9a-f]{2}/i;

function decodePercentEncoded(value) {
  if (!PERCENT_ESCAPE_PATTERN.test(value)) return value;

  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeImageReference(value) {
  if (typeof value !== 'string' || !PERCENT_ESCAPE_PATTERN.test(value)) {
    return value;
  }
  if (IMAGE_REFERENCE_PATTERN.test(value) || parseBase64Image(value)) {
    return value;
  }

  const decoded = decodePercentEncoded(value);
  if (
    decoded !== value &&
    (IMAGE_REFERENCE_PATTERN.test(decoded) || parseBase64Image(decoded))
  ) {
    return decoded;
  }
  return value;
}

function normalizeValue(value, key) {
  if (typeof value === 'string') {
    if (IMAGE_FIELDS.has(key)) return normalizeImageReference(value);
    return DISPLAY_TEXT_FIELDS.has(key) ? decodePercentEncoded(value) : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item, key));
  }
  if (!value || typeof value !== 'object') return value;

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;

  return Object.fromEntries(
    Object.entries(value).map(([childKey, child]) => [
      childKey,
      normalizeValue(child, childKey),
    ]),
  );
}

function normalizeMainPageInfoDocument(document) {
  return normalizeValue(document, '');
}

module.exports = {
  normalizeImageReference,
  normalizeMainPageInfoDocument,
};
