const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const express = require('express');
const { randomBytes, randomUUID } = require('node:crypto');

const {
  authVersionFor,
  createAuthenticate,
  createAuthTokenPayload,
  createUserManagementRouter,
  hasCurrentAuthVersion,
  signAuthPayload,
} = require('../user_management');

const secret = randomBytes(32).toString('hex');
const accounts = {
  admin: { userId: randomUUID(), email: `${randomUUID()}@example.invalid` },
  staff: { userId: randomUUID(), email: `${randomUUID()}@example.invalid` },
  student: { userId: randomUUID(), email: `${randomUUID()}@example.invalid` },
  otherStudent: {
    userId: randomUUID(),
    email: `${randomUUID()}@example.invalid`,
  },
};
const passwords = {
  existing: makeTestPassword(),
  provision: makeTestPassword(),
  changed: makeTestPassword(),
  old: makeTestPassword(),
  next: makeTestPassword(),
};

function makeTestPassword() {
  return `${randomBytes(24).toString('hex')}A1!`;
}

async function createHarness() {
  const existingPasswordHash = await bcrypt.hash(passwords.existing, 10);
  const schoolRecords = new Map([
    [accounts.admin.userId, { studentOrStaffProfile: true }],
    [accounts.staff.userId, { studentOrStaffProfile: true }],
    [accounts.student.userId, { studentOrStaffProfile: true }],
    [accounts.otherStudent.userId, { studentOrStaffProfile: true }],
  ]);
  const users = new Map([
    [
      accounts.admin.userId,
      {
        _id: randomUUID(),
        ...accounts.admin,
        role: 'admin',
        password: existingPasswordHash,
      },
    ],
    [
      accounts.staff.userId,
      {
        _id: randomUUID(),
        ...accounts.staff,
        role: 'staff',
        password: existingPasswordHash,
      },
    ],
    [
      accounts.student.userId,
      {
        _id: randomUUID(),
        ...accounts.student,
        role: 'student',
        password: existingPasswordHash,
      },
    ],
    [
      accounts.otherStudent.userId,
      {
        _id: randomUUID(),
        ...accounts.otherStudent,
        role: 'student',
        password: existingPasswordHash,
      },
    ],
  ]);
  const legacyAccount = {
    _id: randomUUID(),
    userId: randomUUID(),
    email: `${randomUUID()}@example.invalid`,
    role: 'student',
    password: existingPasswordHash,
  };
  const updateState = { failNext: false };
  let sequence = 1;
  const repository = {
    async list(role) {
      return [...users.values()].filter((user) => !role || user.role === role);
    },
    async findById(id) {
      const user = users.get(id) || [...users.values()].find((entry) => entry._id === id);
      if (user) return { credential: user, collection: 'credentials', legacy: false };
      if (id === legacyAccount.userId || id === legacyAccount._id) {
        return { credential: legacyAccount, collection: 'users', legacy: true };
      }
      return null;
    },
    async findByIdentity(userId, role) {
      return [...users.values()].find((user) => user.userId === userId && user.role === role) || null;
    },
    async findConflict(filter) {
      return [...users.values()].find((user) =>
        Object.entries(filter).every(([key, value]) => user[key] === value)) || null;
    },
    async create(user) {
      const created = { ...user, _id: `db-created-${sequence++}` };
      users.set(created.userId, created);
      return created;
    },
    async update(found, updates) {
      if (updateState.failNext) {
        updateState.failNext = false;
        throw new Error('Simulated credential write failure.');
      }
      Object.assign(found.credential, updates);
      return found.credential;
    },
    async remove(found) {
      users.delete(found.credential.userId);
    },
  };
  const authenticate = createAuthenticate({ secret, loadUser: repository.findByIdentity });
  const app = express();
  app.use(express.json());
  app.use('/api/users', createUserManagementRouter({
    express,
    authenticate,
    repository,
    bcrypt,
  }));
  app.use((error, _req, res, _next) => {
    res.status(500).json({ message: 'Unexpected test error.' });
  });

  return { app, repository, users, schoolRecords, legacyAccount, updateState };
}

async function withServer(app, callback) {
  const server = app.listen(0);
  try {
    const address = server.address();
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()));
  }
}

function token(
  userId,
  role,
  expiresAt = Math.floor(Date.now() / 1000) + 3600,
  authVersion = 0,
) {
  return signAuthPayload({ userId, role, exp: expiresAt, authVersion }, secret);
}

function headers(userId, role, authVersion = 0) {
  return {
    Authorization: `Bearer ${token(userId, role, undefined, authVersion)}`,
    'Content-Type': 'application/json',
  };
}

test('user management denies unauthenticated CRUD and invalid or expired tokens', async () => {
  const { app } = await createHarness();
  await withServer(app, async (baseUrl) => {
    for (const [method, path] of [
      ['GET', '/api/users'],
      ['POST', '/api/users'],
      ['PUT', `/api/users/${accounts.student.userId}`],
      ['DELETE', `/api/users/${accounts.student.userId}`],
    ]) {
      const response = await fetch(`${baseUrl}${path}`, { method });
      assert.equal(response.status, 401, `${method} ${path}`);
    }

    for (const authorization of [
      'Bearer invalid-token',
      `Bearer ${token('student-1', 'student', Math.floor(Date.now() / 1000) - 1)}`,
    ]) {
      const response = await fetch(`${baseUrl}/api/users`, {
        headers: { Authorization: authorization },
      });
      assert.equal(response.status, 401);
    }
  });
});

test('ordinary users cannot create users, access other accounts, or change roles', async () => {
  const { app } = await createHarness();
  await withServer(app, async (baseUrl) => {
    const newUserId = randomUUID();
    const newUserEmail = `${randomUUID()}@example.invalid`;
    const create = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: headers(accounts.student.userId, 'student'),
      body: JSON.stringify({
        userId: newUserId,
        email: newUserEmail,
        password: passwords.provision,
        role: 'admin',
      }),
    });
    assert.equal(create.status, 403);

    const changeOtherPassword = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
      method: 'PUT',
      headers: headers(accounts.student.userId, 'student'),
      body: JSON.stringify({ password: passwords.changed }),
      },
    );
    assert.equal(changeOtherPassword.status, 403);

    const changeRole = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}`,
      {
      method: 'PUT',
      headers: headers(accounts.student.userId, 'student'),
      body: JSON.stringify({ role: 'admin' }),
      },
    );
    assert.equal(changeRole.status, 403);

    const deleteOther = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
      method: 'DELETE',
      headers: headers(accounts.student.userId, 'student'),
      },
    );
    assert.equal(deleteOther.status, 403);

    const deleteSelf = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}`,
      {
        method: 'DELETE',
        headers: headers(accounts.student.userId, 'student'),
      },
    );
    assert.equal(deleteSelf.status, 403);
  });
});

test('only admins can set or clear the password-change requirement', async () => {
  const { app, users } = await createHarness();
  await withServer(app, async (baseUrl) => {
    const unauthenticated = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}/password-change-required`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mustChangePassword: true }),
      },
    );
    assert.equal(unauthenticated.status, 401);

    for (const userId of [accounts.student.userId, accounts.otherStudent.userId]) {
      const response = await fetch(
        `${baseUrl}/api/users/${userId}/password-change-required`,
        {
          method: 'PATCH',
          headers: headers(accounts.student.userId, 'student'),
          body: JSON.stringify({ mustChangePassword: true }),
        },
      );
      assert.equal(response.status, 403);
    }

    assert.equal(users.get(accounts.student.userId).mustChangePassword, undefined);
    assert.equal(users.get(accounts.otherStudent.userId).mustChangePassword, undefined);
  });
});

test('admins can toggle the requirement for student and staff records safely', async () => {
  const { app, users } = await createHarness();
  await withServer(app, async (baseUrl) => {
    const existingAccount = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      { headers: headers(accounts.admin.userId, 'admin') },
    );
    assert.equal(existingAccount.status, 200);
    const existingPayload = await existingAccount.json();
    assert.equal(existingPayload.mustChangePassword, false);
    assert.equal('password' in existingPayload, false);

    for (const [userId, required] of [
      [accounts.student.userId, true],
      [accounts.staff.userId, true],
      [accounts.student.userId, false],
    ]) {
      const response = await fetch(
        `${baseUrl}/api/users/${userId}/password-change-required`,
        {
          method: 'PATCH',
          headers: headers(accounts.admin.userId, 'admin'),
          body: JSON.stringify({ mustChangePassword: required }),
        },
      );

      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.mustChangePassword, required);
      assert.equal('password' in payload, false);
      assert.equal('passwordHash' in payload, false);
      assert.equal(JSON.stringify(payload).includes(passwords.existing), false);
      assert.equal(users.get(userId).mustChangePassword, required);
    }
  });
});

test('admin requirement changes invalidate tokens issued at prior versions', async () => {
  const { app, users } = await createHarness();
  await withServer(app, async (baseUrl) => {
    const enable = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}/password-change-required`,
      {
        method: 'PATCH',
        headers: headers(accounts.admin.userId, 'admin'),
        body: JSON.stringify({ mustChangePassword: true }),
      },
    );
    assert.equal(enable.status, 200);
    assert.equal(users.get(accounts.student.userId).authVersion, 1);

    const preRequirementToken = await fetch(`${baseUrl}/api/users`, {
      headers: headers(accounts.student.userId, 'student', 0),
    });
    assert.equal(preRequirementToken.status, 401);

    const disable = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}/password-change-required`,
      {
        method: 'PATCH',
        headers: headers(accounts.admin.userId, 'admin'),
        body: JSON.stringify({ mustChangePassword: false }),
      },
    );
    assert.equal(disable.status, 200);
    assert.equal(users.get(accounts.student.userId).authVersion, 2);

    const pendingToken = await fetch(`${baseUrl}/api/users`, {
      headers: headers(accounts.student.userId, 'student', 1),
    });
    assert.equal(pendingToken.status, 401);
  });
});

test('password-change requirement rejects missing, legacy, and admin accounts', async () => {
  const { app, legacyAccount } = await createHarness();
  await withServer(app, async (baseUrl) => {
    const missing = await fetch(
      `${baseUrl}/api/users/missing-user/password-change-required`,
      {
        method: 'PATCH',
        headers: headers(accounts.admin.userId, 'admin'),
        body: JSON.stringify({ mustChangePassword: true }),
      },
    );
    assert.equal(missing.status, 404);

    const legacy = await fetch(
      `${baseUrl}/api/users/${legacyAccount.userId}/password-change-required`,
      {
        method: 'PATCH',
        headers: headers(accounts.admin.userId, 'admin'),
        body: JSON.stringify({ mustChangePassword: true }),
      },
    );
    assert.equal(legacy.status, 409);

    const adminTarget = await fetch(
      `${baseUrl}/api/users/${accounts.admin.userId}/password-change-required`,
      {
        method: 'PATCH',
        headers: headers(accounts.admin.userId, 'admin'),
        body: JSON.stringify({ mustChangePassword: true }),
      },
    );
    assert.equal(adminTarget.status, 422);
  });
});

test('password-change requirement accepts only a boolean flag', async () => {
  const { app } = await createHarness();
  await withServer(app, async (baseUrl) => {
    for (const body of [
      { mustChangePassword: 'true' },
      { mustChangePassword: 1 },
      { mustChangePassword: true, password: passwords.changed },
    ]) {
      const response = await fetch(
        `${baseUrl}/api/users/${accounts.student.userId}/password-change-required`,
        {
          method: 'PATCH',
          headers: headers(accounts.admin.userId, 'admin'),
          body: JSON.stringify(body),
        },
      );
      assert.equal(response.status, 422);
    }
  });
});

test('authentication token versions preserve old sessions only at version zero', () => {
  const oldUser = { userId: 'old-user', role: 'student' };
  const currentUser = { ...oldUser, authVersion: 3 };
  const payload = createAuthTokenPayload(currentUser, 'student', 1234);

  assert.equal(authVersionFor(oldUser), 0);
  assert.equal(payload.authVersion, 3);
  assert.equal(hasCurrentAuthVersion({}, oldUser), true);
  assert.equal(hasCurrentAuthVersion({ authVersion: 0 }, currentUser), false);
  assert.equal(hasCurrentAuthVersion(payload, currentUser), true);
});

test('pending users cannot use normal APIs or stale tokens', async () => {
  const { app, users } = await createHarness();
  const pending = users.get(accounts.student.userId);
  pending.mustChangePassword = true;
  pending.authVersion = 1;

  await withServer(app, async (baseUrl) => {
    const staleToken = await fetch(`${baseUrl}/api/users`, {
      headers: headers(accounts.student.userId, 'student', 0),
    });
    assert.equal(staleToken.status, 401);

    const normalRoute = await fetch(`${baseUrl}/api/users`, {
      headers: headers(accounts.student.userId, 'student', 1),
    });
    assert.equal(normalRoute.status, 403);
    assert.equal((await normalRoute.json()).code, 'PASSWORD_CHANGE_REQUIRED');

    const adminAction = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}/password-change-required`,
      {
        method: 'PATCH',
        headers: headers(accounts.student.userId, 'student', 1),
        body: JSON.stringify({ mustChangePassword: false }),
      },
    );
    assert.equal(adminAction.status, 403);
    assert.equal(pending.mustChangePassword, true);
  });
});

test('pending users may change only their own password and old tokens expire', async () => {
  const { app, users } = await createHarness();
  const pending = users.get(accounts.student.userId);
  pending.mustChangePassword = true;
  pending.authVersion = 1;
  const otherPasswordBefore = users.get(accounts.otherStudent.userId).password;

  await withServer(app, async (baseUrl) => {
    const otherAccountUpdate = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
        method: 'PUT',
        headers: headers(accounts.student.userId, 'student', 1),
        body: JSON.stringify({
          currentPassword: passwords.existing,
          password: passwords.changed,
        }),
      },
    );
    assert.equal(otherAccountUpdate.status, 403);
    assert.equal(users.get(accounts.otherStudent.userId).password, otherPasswordBefore);

    const changed = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}`,
      {
        method: 'PUT',
        headers: headers(accounts.student.userId, 'student', 1),
        body: JSON.stringify({
          currentPassword: passwords.existing,
          password: passwords.next,
        }),
      },
    );
    assert.equal(changed.status, 200);
    const payload = await changed.json();
    assert.equal(payload.mustChangePassword, false);
    assert.equal('password' in payload, false);
    assert.equal('passwordHash' in payload, false);
    assert.equal(await bcrypt.compare(passwords.next, pending.password), true);
    assert.equal(pending.mustChangePassword, false);
    assert.equal(pending.authVersion, 2);

    const oldRestrictedToken = await fetch(`${baseUrl}/api/users`, {
      headers: headers(accounts.student.userId, 'student', 1),
    });
    assert.equal(oldRestrictedToken.status, 401);
  });
});

test('invalid new password leaves the requirement and existing hash unchanged', async () => {
  const { app, users } = await createHarness();
  const pending = users.get(accounts.student.userId);
  pending.mustChangePassword = true;
  pending.authVersion = 1;
  const passwordHashBefore = pending.password;

  await withServer(app, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}`,
      {
        method: 'PUT',
        headers: headers(accounts.student.userId, 'student', 1),
        body: JSON.stringify({
          currentPassword: passwords.existing,
          password: 'short',
        }),
      },
    );

    assert.equal(response.status, 422);
    assert.equal(pending.mustChangePassword, true);
    assert.equal(pending.authVersion, 1);
    assert.equal(pending.password, passwordHashBefore);
  });
});

test('failed credential writes keep the password-change requirement enabled', async () => {
  const { app, users, updateState } = await createHarness();
  const pending = users.get(accounts.student.userId);
  pending.mustChangePassword = true;
  pending.authVersion = 1;
  const passwordHashBefore = pending.password;
  updateState.failNext = true;

  await withServer(app, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}`,
      {
        method: 'PUT',
        headers: headers(accounts.student.userId, 'student', 1),
        body: JSON.stringify({
          currentPassword: passwords.existing,
          password: passwords.next,
        }),
      },
    );

    assert.equal(response.status, 500);
    assert.equal(pending.mustChangePassword, true);
    assert.equal(pending.authVersion, 1);
    assert.equal(pending.password, passwordHashBefore);
  });
});

test('admins can provision and manage users without exposing password hashes', async () => {
  const { app, users } = await createHarness();
  await withServer(app, async (baseUrl) => {
    const newUserId = randomUUID();
    const newUserEmail = `${randomUUID()}@example.invalid`;
    const create = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: headers(accounts.admin.userId, 'admin'),
      body: JSON.stringify({
        userId: newUserId,
        email: newUserEmail,
        password: passwords.provision,
        role: 'student',
      }),
    });
    assert.equal(create.status, 201);
    const created = await create.json();
    assert.equal(created.userId, newUserId);
    assert.equal(created.mustChangePassword, false);
    assert.equal('password' in created, false);
    assert.equal('passwordHash' in created, false);

    const stored = users.get(newUserId);
    assert.notEqual(stored.password, passwords.provision);
    assert.equal(await bcrypt.compare(passwords.provision, stored.password), true);

    const update = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
      method: 'PUT',
      headers: headers(accounts.admin.userId, 'admin'),
      body: JSON.stringify({ password: passwords.changed }),
      },
    );
    assert.equal(update.status, 200);
    assert.equal('password' in await update.json(), false);
    assert.equal(
      await bcrypt.compare(
        passwords.changed,
        users.get(accounts.otherStudent.userId).password,
      ),
      true,
    );

    const unchangedEmail = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
        method: 'PUT',
        headers: headers(accounts.admin.userId, 'admin'),
        body: JSON.stringify({ email: accounts.otherStudent.email }),
      },
    );
    assert.equal(unchangedEmail.status, 200);
    const unchangedEmailResult = await unchangedEmail.json();
    assert.equal(unchangedEmailResult.email, accounts.otherStudent.email);

    const remove = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
      method: 'DELETE',
      headers: headers(accounts.admin.userId, 'admin'),
      },
    );
    assert.equal(remove.status, 200);
    const removalResult = await remove.json();
    assert.match(removalResult.message, /login credential deleted/i);
    assert.match(removalResult.message, /school records were not deleted/i);
    assert.equal(users.has(accounts.otherStudent.userId), false);
  });
});

test('admin deletion cannot remove own credential and deleted credentials invalidate tokens', async () => {
  const { app, users, schoolRecords } = await createHarness();
  await withServer(app, async (baseUrl) => {
    const selfDelete = await fetch(
      `${baseUrl}/api/users/${accounts.admin.userId}`,
      {
        method: 'DELETE',
        headers: headers(accounts.admin.userId, 'admin'),
      },
    );
    assert.equal(selfDelete.status, 409);
    assert.equal(users.has(accounts.admin.userId), true);

    const deleteOther = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
        method: 'DELETE',
        headers: headers(accounts.admin.userId, 'admin'),
      },
    );
    assert.equal(deleteOther.status, 200);

    const deletedCredentialToken = await fetch(
      `${baseUrl}/api/users/${accounts.otherStudent.userId}`,
      {
        headers: headers(accounts.otherStudent.userId, 'student'),
      },
    );
    assert.equal(deletedCredentialToken.status, 401);
    assert.equal(users.has(accounts.otherStudent.userId), false);
    assert.equal(schoolRecords.has(accounts.otherStudent.userId), true);
  });
});

test('ordinary users must verify their existing password to change it', async () => {
  const { app, users } = await createHarness();
  users.get(accounts.student.userId).password = await bcrypt.hash(
    passwords.old,
    10,
  );

  await withServer(app, async (baseUrl) => {
    const unauthorized = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}`,
      {
      method: 'PUT',
      headers: headers(accounts.student.userId, 'student'),
      body: JSON.stringify({ password: passwords.next }),
      },
    );
    assert.equal(unauthorized.status, 403);

    const authorized = await fetch(
      `${baseUrl}/api/users/${accounts.student.userId}`,
      {
      method: 'PUT',
      headers: headers(accounts.student.userId, 'student'),
      body: JSON.stringify({
        currentPassword: passwords.old,
        password: passwords.next,
      }),
      },
    );
    assert.equal(authorized.status, 200);
    assert.equal(
      await bcrypt.compare(
        passwords.next,
        users.get(accounts.student.userId).password,
      ),
      true,
    );
  });
});
