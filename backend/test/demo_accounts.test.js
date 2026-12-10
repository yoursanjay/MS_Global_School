const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

const {
  DEMO_ACCOUNT_DEFINITIONS,
  isDemoAccountsEnabled,
  ensureDemoAccounts,
} = require('../demo_accounts');

function createInMemoryCollection(initialDocs = []) {
  const docs = [...initialDocs];
  return {
    docs,
    async findOne(query) {
      if (query && Array.isArray(query.$or)) {
        return docs.find((doc) =>
          query.$or.some((clause) =>
            Object.entries(clause).every(([k, v]) => doc[k] === v),
          ),
        ) || null;
      }
      return null;
    },
    async insertOne(doc) {
      docs.push(doc);
      return { insertedId: doc.userId };
    },
  };
}

test('production configuration never enables demo accounts', () => {
  assert.equal(isDemoAccountsEnabled({ NODE_ENV: 'production', ENABLE_DEMO_ACCOUNTS: 'true' }), false);
  assert.equal(isDemoAccountsEnabled({ NODE_ENV: 'PRODUCTION', ENABLE_DEMO_ACCOUNTS: 'true' }), false);
  assert.equal(isDemoAccountsEnabled({ NODE_ENV: 'production', ENABLE_DEMO_ACCOUNTS: 'false' }), false);
  assert.equal(isDemoAccountsEnabled({ NODE_ENV: 'development' }), false);
  assert.equal(isDemoAccountsEnabled({ NODE_ENV: 'development', ENABLE_DEMO_ACCOUNTS: 'false' }), false);
  assert.equal(isDemoAccountsEnabled({ NODE_ENV: 'test', ENABLE_DEMO_ACCOUNTS: 'true' }), true);
});

test('ensureDemoAccounts creates all 3 roles with hashed passwords and rejects wrong passwords', async () => {
  const studentCredentialsCollection = createInMemoryCollection();
  const staffCredentialsCollection = createInMemoryCollection();
  const adminCredentialsCollection = createInMemoryCollection();

  const result = await ensureDemoAccounts(
    {
      studentCredentialsCollection,
      staffCredentialsCollection,
      adminCredentialsCollection,
    },
    {
      env: { NODE_ENV: 'test', ENABLE_DEMO_ACCOUNTS: 'true' },
      saltRounds: 4,
    },
  );

  assert.deepEqual(result, { enabled: true, created: 3, skipped: 0 });
  assert.equal(studentCredentialsCollection.docs.length, 1);
  assert.equal(staffCredentialsCollection.docs.length, 1);
  assert.equal(adminCredentialsCollection.docs.length, 1);

  const byRole = {
    student: studentCredentialsCollection.docs[0],
    staff: staffCredentialsCollection.docs[0],
    admin: adminCredentialsCollection.docs[0],
  };

  for (const def of DEMO_ACCOUNT_DEFINITIONS) {
    const stored = byRole[def.role];
    assert.equal(stored.userId, def.userId);
    assert.equal(stored.role, def.role);
    assert.equal(stored.isDemoAccount, true);
    assert.notEqual(stored.password, def.password);
    assert.match(stored.password, /^\$2[aby]\$/);
    assert.equal(await bcrypt.compare(def.password, stored.password), true);
    assert.equal(await bcrypt.compare('WrongPassword123!', stored.password), false);
  }
});

test('ensureDemoAccounts does not overwrite existing accounts', async () => {
  const existingStudent = {
    userId: 'Student01',
    email: 'real-student@msglobal.edu',
    role: 'student',
    password: 'existing-hash-value',
  };
  const studentCredentialsCollection = createInMemoryCollection([existingStudent]);
  const staffCredentialsCollection = createInMemoryCollection();
  const adminCredentialsCollection = createInMemoryCollection();

  const result = await ensureDemoAccounts(
    {
      studentCredentialsCollection,
      staffCredentialsCollection,
      adminCredentialsCollection,
    },
    {
      env: { NODE_ENV: 'test', ENABLE_DEMO_ACCOUNTS: 'true' },
      saltRounds: 4,
    },
  );

  assert.deepEqual(result, { enabled: true, created: 2, skipped: 1 });
  assert.equal(studentCredentialsCollection.docs.length, 1);
  assert.equal(studentCredentialsCollection.docs[0].password, 'existing-hash-value');
});
