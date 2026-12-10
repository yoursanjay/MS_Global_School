const assert = require('node:assert/strict');
const { test } = require('node:test');
const { applicationDefault, cert, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');

test('Firebase Admin modular APIs support app initialization and ID-token verification', async () => {
  assert.equal(typeof applicationDefault, 'function');
  assert.equal(typeof cert, 'function');

  const app = initializeApp(
    { projectId: 'firebase-admin-compatibility-test' },
    'firebase-admin-compatibility-test',
  );
  try {
    assert.equal(typeof getAuth(app).verifyIdToken, 'function');
  } finally {
    await app.delete();
  }
});
