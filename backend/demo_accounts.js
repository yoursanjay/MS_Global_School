const bcrypt = require('bcrypt');

const DEMO_ACCOUNT_DEFINITIONS = Object.freeze([
  {
    role: 'student',
    userId: 'Student01',
    email: 'student01@demo.msglobal.local',
    password: process.env.DEMO_STUDENT_PASSWORD || 'Student123#',
  },
  {
    role: 'staff',
    userId: 'Staff01',
    email: 'staff01@demo.msglobal.local',
    password: process.env.DEMO_STAFF_PASSWORD || 'Staff123#',
  },
  {
    role: 'admin',
    userId: 'Admin01',
    email: 'admin01@demo.msglobal.local',
    password: process.env.DEMO_ADMIN_PASSWORD || 'Admin123#',
  },
]);

function isDemoAccountsEnabled(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  if (nodeEnv === 'production') {
    return false;
  }
  return String(env.ENABLE_DEMO_ACCOUNTS || '').trim().toLowerCase() === 'true';
}

function getCollectionForRole(collections, role) {
  switch (role) {
    case 'student':
      return collections.studentCredentialsCollection;
    case 'staff':
      return collections.staffCredentialsCollection;
    case 'admin':
      return collections.adminCredentialsCollection;
    default:
      return null;
  }
}

async function ensureDemoAccounts(collections, options = {}) {
  const env = options.env || process.env;
  if (!isDemoAccountsEnabled(env)) {
    return { enabled: false, created: 0, skipped: 0 };
  }

  const bcryptLib = options.bcryptLib || bcrypt;
  const saltRounds = Number.isInteger(options.saltRounds) ? options.saltRounds : 10;
  let created = 0;
  let skipped = 0;

  for (const account of DEMO_ACCOUNT_DEFINITIONS) {
    const collection = getCollectionForRole(collections, account.role);
    if (!collection) {
      continue;
    }

    const existing = await collection.findOne({
      $or: [{ userId: account.userId }, { email: account.email }],
    });

    if (existing) {
      skipped += 1;
      continue;
    }

    const hashedPassword = await bcryptLib.hash(account.password, saltRounds);
    await collection.insertOne({
      userId: account.userId,
      email: account.email,
      role: account.role,
      password: hashedPassword,
      isDemoAccount: true,
      createdAt: new Date().toISOString(),
    });
    created += 1;
  }

  return { enabled: true, created, skipped };
}

module.exports = {
  DEMO_ACCOUNT_DEFINITIONS,
  isDemoAccountsEnabled,
  ensureDemoAccounts,
};
