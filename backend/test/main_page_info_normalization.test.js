'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  normalizeImageReference,
  normalizeMainPageInfoDocument,
} = require('../main_page_info_normalization');

const jpegBase64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x01,
  0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09,
  0x0a, 0x0b, 0x0c, 0x0d,
]).toString('base64');

test('main-page normalization decodes encoded display text in known fields', () => {
  const document = {
    schoolSettings: {
      schoolName: 'M%20M%20HSS',
      schoolQuote: 'A%20School%20that%20fosters',
      runningContent: ['Independence%20Day'],
      schoolWebsite: 'https://school.example/a%20b',
    },
    gradePage: {
      grade10: {
        students: [{ studentName: 'Student%20Name', marks: '492%2F500' }],
      },
    },
  };

  const normalized = normalizeMainPageInfoDocument(document);

  assert.equal(normalized.schoolSettings.schoolName, 'M M HSS');
  assert.equal(normalized.schoolSettings.schoolQuote, 'A School that fosters');
  assert.deepEqual(normalized.schoolSettings.runningContent, ['Independence Day']);
  assert.equal(normalized.schoolSettings.schoolWebsite, 'https://school.example/a%20b');
  assert.equal(normalized.gradePage.grade10.students[0].studentName, 'Student Name');
  assert.equal(normalized.gradePage.grade10.students[0].marks, '492/500');
  assert.equal(document.schoolSettings.schoolName, 'M%20M%20HSS');
});

test('image normalization decodes only recognized encoded image sources', () => {
  const dataUrl = `data:image/jpeg;base64,${jpegBase64}`;
  const encodedDataUrl = encodeURIComponent(dataUrl);
  const encodedUrl = encodeURIComponent('https://cdn.example/photo.jpg');
  const normalUrl = 'https://cdn.example/photo%20one.jpg';

  assert.equal(normalizeImageReference(encodedDataUrl), dataUrl);
  assert.equal(
    normalizeImageReference(encodedUrl),
    'https://cdn.example/photo.jpg',
  );
  assert.equal(normalizeImageReference(normalUrl), normalUrl);
  assert.equal(normalizeImageReference('%20not-an-image'), '%20not-an-image');
});
