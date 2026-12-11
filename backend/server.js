const express = require('express');
const cors = require('cors');
const compression = require('compression');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const { createHash } = require('node:crypto');
const multer = require('multer');
const { Readable } = require('stream');
const { MongoClient, ObjectId, GridFSBucket } = require('mongodb');
const bcrypt = require('bcrypt');
const { applicationDefault, cert, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const sharp = require('sharp');
const { authorizeRequestRole, isRecordOwner } = require('./authorization');
const {
  createAuthenticate,
  createAuthTokenPayload,
  createUserManagementRouter,
  hasCurrentAuthVersion,
  signAuthPayload: signAuthTokenPayload,
  verifyAuthToken: verifySignedAuthToken,
} = require('./user_management');
const {
  createMongoReadinessHandler,
  createMongoConnector,
  getMongoConnectionDiagnostics,
  readBackendConfig,
  runStartupDatabaseSetup,
  uploadGroupPhotoToGridFS,
  validateBackendConfig,
  validateFirebaseServiceAccountProject,
} = require('./staging_safety');
const {
  createCorsMiddleware,
  parseAllowedOrigins,
  validateProductionOrigins,
} = require('./cors_middleware');
const { createSplashRouter } = require('./splash_routes');
const { createPerformanceInstrumentation } = require('./performance_instrumentation');
const { buildCampaignPerformance } = require('./campaign_performance');
const { createMainPageInfoCache } = require('./main_page_info_cache');
const {
  acceptsWebp,
  createImageVariantCache,
  createWebpBuffer,
  detectImageContentType,
} = require('./image_optimizer');
const {
  createMainPageInfoResponsePipeline,
  externalizeLargeSchoolPhotos,
  getMainPageInfoImageField,
  getMainPageInfoImageGridFsId,
  parseMainPageInfoImage,
  preserveStoredProfilePhotos,
  rebaseLegacyBackendImageReferences,
} = require('./main_page_info_images');
const {
  createMainPageInfoCacheMiddleware,
  filterMainPageInfoForUser,
  projectPublicAchievements,
} = require('./main_page_info_security');
const {
  normalizeImageReference,
  normalizeMainPageInfoDocument,
} = require('./main_page_info_normalization');
const {
  ensureDemoAccounts,
  isDemoAccountsEnabled,
} = require('./demo_accounts');

if (process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: path.join(__dirname, 'env.development') });
}

const app = express();
app.set('trust proxy', true);
const backendConfig = readBackendConfig(process.env);
validateBackendConfig(backendConfig);
const { port, mongoUri, mongoDatabase, runStartupMigrations } = backendConfig;
const uploadDirectory = path.join(__dirname, 'uploads');
const authSecret = process.env.AUTH_SECRET;
if (!authSecret || authSecret.length < 32) {
  throw new Error('AUTH_SECRET must be configured with at least 32 characters.');
}

const configuredCorsOrigins = parseAllowedOrigins(process.env.CORS_ORIGINS);
if (process.env.NODE_ENV === 'production') {
  validateProductionOrigins(configuredCorsOrigins);
}
const allowedCorsOrigins = new Set(configuredCorsOrigins);

fs.mkdirSync(uploadDirectory, { recursive: true });
const servePublicUpload = express.static(uploadDirectory, {
  maxAge: '7d',
  immutable: true,
  setHeaders(res) {
    if (res.locals.medicalReport === true) {
      res.setHeader('Cache-Control', 'private, no-store');
    }
  },
});

app.use(createCorsMiddleware({
  cors,
  allowedOrigins: [...allowedCorsOrigins],
  onRejectedOrigin(origin, method) {
    console.warn(`Rejected CORS ${method} request from unconfigured origin: ${origin}`);
  },
}));
app.use(express.json({ limit: '10mb' }));
app.use(compression());
const performanceInstrumentation = createPerformanceInstrumentation({ env: process.env });
const mainPageDocumentCache = createMainPageInfoCache({ ttlMs: 5000 });
const mainPageResponseCache = createMainPageInfoCache({ ttlMs: 5000 });
const imageVariantCache = createImageVariantCache({
  maxBytes: 48 * 1024 * 1024,
  maxEntryBytes: 12 * 1024 * 1024,
});
const MAX_BUFFERED_IMAGE_BYTES = 12 * 1024 * 1024;
app.use(performanceInstrumentation.middleware);
app.use('/uploads', (req, res, next) => {
  void (async () => {
    const filename = path.basename(req.path);
    if (filename) {
      await connectMongo();
      const referencePattern = `(?:^|/)(?:uploads/)?${escapeRegex(filename)}(?:[?#].*)?$`;
      const medicalReport = await medicalEventCollection.findOne({
        reportImage: { $regex: referencePattern },
      });
      if (medicalReport) {
        res.locals.medicalReport = true;
        res.setHeader('Cache-Control', 'private, no-store');
        return requireAdmin(req, res, (error) => {
          if (error) return next(error);
          return servePublicUpload(req, res, next);
        });
      }
    }
    return servePublicUpload(req, res, next);
  })().catch((error) => {
    console.error('GET /uploads authorization check failed:', error);
    if (!res.headersSent) {
      return res.status(500).json({ message: 'Unable to load upload.' });
    }
  });
});
app.use('/api/mainpage-info', createMainPageInfoCacheMiddleware());
app.use('/api/groups', (req, res, next) => {
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'private, max-age=15, stale-while-revalidate=60');
  }
  next();
});

function readAuthToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.substring(7) : '';
}

function normalizeRole(value) {
  const role = String(value ?? '').trim().toLowerCase();
  if (role === 'teacher' || role === 'teachers') return 'staff';
  if (role === 'admins') return 'admin';
  if (role === 'students') return 'student';
  return role;
}

function credentialCollectionForRole(role) {
  switch (normalizeRole(role)) {
    case 'student':
    case 'students':
      return studentCredentialsCollection;
    case 'staff':
    case 'teacher':
    case 'teachers':
      return staffCredentialsCollection;
    case 'admin':
    case 'admins':
      return adminCredentialsCollection;
    default:
      return null;
  }
}

function credentialCollectionEntries() {
  return [
    { role: 'student', collection: studentCredentialsCollection },
    { role: 'staff', collection: staffCredentialsCollection },
    { role: 'admin', collection: adminCredentialsCollection },
  ];
}

async function findCredentialByUserId(userId, role, options) {
  const collection = credentialCollectionForRole(role);
  const credential = collection
    ? options
      ? await collection.findOne({ userId }, options)
      : await collection.findOne({ userId })
    : await findCredentialAcrossRoleCollections({ userId }, options);
  return credential || (options
    ? usersCollection.findOne({ userId }, options)
    : usersCollection.findOne({ userId }));
}

const AUTHENTICATED_CREDENTIAL_PROJECTION = Object.freeze({
  userId: 1,
  userID: 1,
  role: 1,
  status: 1,
  accountStatus: 1,
  State: 1,
  state: 1,
  active: 1,
  isActive: 1,
  enabled: 1,
  isEnabled: 1,
  email: 1,
  emailAddress: 1,
  userEmail: 1,
  mustChangePassword: 1,
  authVersion: 1,
});

async function findCredentialForAuthentication(userId, role) {
  const collection = credentialCollectionForRole(role);
  const options = { projection: AUTHENTICATED_CREDENTIAL_PROJECTION };
  let credential;
  if (collection) {
    credential = await collection.findOne({ userId }, options);
  } else {
    const credentials = await Promise.all(
      credentialCollectionEntries().map((entry) => entry.collection.findOne({ userId }, options)),
    );
    credential = credentials.find(Boolean) || null;
  }
  return credential || usersCollection.findOne({ userId }, options);
}

function credentialLookupVariants(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return [];

  const normalized = raw.toLowerCase();
  const variants = [raw, normalized];
  const unique = new Set();
  for (const variant of variants) {
    if (variant) unique.add(variant);
  }

  const lookupKeys = [
    'email',
    'emailAddress',
    'userEmail',
    'adminEmail',
    'staffEmail',
    'studentEmail',
    'username',
    'userName',
    'userId',
    'identifier',
    'accountId',
    'login',
  ];

  const filters = [];
  for (const key of lookupKeys) {
    for (const variant of unique) {
      filters.push({ [key]: variant });
    }
  }

  return filters;
}

async function findCredentialAcrossRoleCollections(filter, options) {
  const credentials = await Promise.all(
    credentialCollectionEntries().map((entry) => options
      ? entry.collection.findOne(filter, options)
      : entry.collection.findOne(filter)),
  );
  return credentials.find(Boolean) || null;
}

async function findCredentialByIdentifier(identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) return null;

  const filters = credentialLookupVariants(raw);
  if (filters.length === 0) return null;

  for (const collectionEntry of credentialCollectionEntries()) {
    const match = await collectionEntry.collection.findOne({ $or: filters });
    if (match) return match;
  }

  return usersCollection.findOne({ $or: filters });
}

async function findCredentialById(id) {
  for (const entry of credentialCollectionEntries()) {
    try {
      const credential = await entry.collection.findOne({ _id: new ObjectId(id) });
      if (credential) return { credential, collection: entry.collection, legacy: false };
    } catch (_) {
      // Continue with the string userId lookup below.
    }
    const credential = await entry.collection.findOne({ userId: id });
    if (credential) return { credential, collection: entry.collection, legacy: false };
  }

  let legacy;
  try {
    legacy = await usersCollection.findOne({ _id: new ObjectId(id) });
  } catch (_) {
    legacy = await usersCollection.findOne({ userId: id });
  }
  return legacy ? { credential: legacy, collection: usersCollection, legacy: true } : null;
}

async function findCredentialConflict(filter) {
  const roleCredential = await findCredentialAcrossRoleCollections(filter);
  return roleCredential || usersCollection.findOne(filter);
}

async function listCredentials(role) {
  const requestedRole = normalizeRole(role);
  const normalizedRole = requestedRole === 'students'
    ? 'student'
    : requestedRole === 'teacher' || requestedRole === 'teachers'
    ? 'staff'
    : requestedRole === 'admin' || requestedRole === 'admins'
    ? 'admin'
    : requestedRole;
  const roleEntries = normalizedRole
    ? credentialCollectionEntries().filter((entry) => entry.role === normalizedRole)
    : credentialCollectionEntries();
  const documents = [];
  for (const entry of roleEntries) {
    documents.push(...await entry.collection.find({}).toArray());
  }

  const legacyFilter = normalizedRole ? { role: normalizedRole } : {};
  const legacyDocuments = await usersCollection.find(legacyFilter).toArray();
  const identities = new Set(documents.flatMap((doc) => [doc.userId, doc.email]).filter(Boolean));
  for (const legacy of legacyDocuments) {
    if (!identities.has(legacy.userId) && !identities.has(legacy.email)) {
      documents.push(legacy);
    }
  }
  return documents;
}

function signAuthPayload(payload) {
  return signAuthTokenPayload(payload, authSecret);
}

function verifyAuthToken(token) {
  return verifySignedAuthToken(token, authSecret);
}

let firebaseAdminInitialized = false;
function initializeFirebaseAdmin() {
  if (firebaseAdminInitialized) return true;

  try {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'ms-global-school-6b39c';
    const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT || '';
    if (rawServiceAccount.trim()) {
      const serviceAccount = JSON.parse(rawServiceAccount);
      validateFirebaseServiceAccountProject(serviceAccount, projectId);
      initializeApp({
        credential: cert(serviceAccount),
        projectId,
      });
      firebaseAdminInitialized = true;
      console.info(`Firebase Admin initialized with service-account credentials for ${projectId}.`);
      return true;
    }

    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      initializeApp({
        credential: applicationDefault(),
        projectId,
      });
      firebaseAdminInitialized = true;
      console.info(`Firebase Admin initialized with application credentials for ${projectId}.`);
      return true;
    }

    // ID-token verification uses Firebase's public signing keys and only needs
    // the Firebase project ID when no server-side write credentials are needed.
    initializeApp({ projectId });
    firebaseAdminInitialized = true;
    console.info(`Firebase Admin initialized for token verification for ${projectId}.`);
    return true;
  } catch (error) {
    console.error('Firebase Admin initialization failed:', error.message || error);
    return false;
  }
}

async function verifyFirebaseTokenFromRequest(req) {
  const token = readAuthToken(req);
  if (!token) return null;

  if (!initializeFirebaseAdmin()) {
    throw new Error('Firebase Admin SDK is not configured on the backend.');
  }

  const decoded = await getAuth().verifyIdToken(token);
  return decoded || null;
}

function isCredentialDocumentAllowed(document) {
  if (!document) return false;

  const normalizedStatus = String(document.status ?? document.accountStatus ?? document.State ?? document.state ?? '').trim().toLowerCase();
  if (['inactive', 'disabled', 'blocked', 'suspended', 'deactivated'].includes(normalizedStatus)) {
    return false;
  }

  if (document.active === false || document.isActive === false || document.enabled === false || document.isEnabled === false) {
    return false;
  }

  return true;
}

async function findAuthorizedCredentialByEmail(email) {
  const raw = String(email || '').trim();
  if (!raw) return null;

  const checks = [
    { role: 'admin', collection: adminCredentialsCollection, name: 'admin-creds' },
    { role: 'staff', collection: staffCredentialsCollection, name: 'staff-creds' },
    { role: 'student', collection: studentCredentialsCollection, name: 'student-creds' },
  ];

  const filters = credentialLookupVariants(raw);
  if (filters.length === 0) return null;

  for (const entry of checks) {
    if (!entry.collection) continue;
    const record = await entry.collection.findOne({ $or: filters });
    if (!record) continue;
    if (!isCredentialDocumentAllowed(record)) continue;
    return { role: entry.role, record, collectionName: entry.name };
  }

  return null;
}

function requireTeacherMutation(req, res, next) {
  const isGroupStudentMessageAction =
    (req.method === 'POST' && /\/messages(?:\/[^/]+\/(?:like|comments))?$/.test(req.path)) ||
    ((req.method === 'PUT' || req.method === 'DELETE') &&
      /\/messages\/[^/]+\/comments\/[^/]+$/.test(req.path));
  if (isGroupStudentMessageAction) {
    return requireRecipientRole(['student', 'staff', 'admin'])(req, res, next);
  }
  const isGroupMenuMutation = req.method !== 'GET' && /\/(events|class-timetable|lesson-plans|homework|today-in-class|messages|photos|news)(\/|$)/.test(req.path);
  if (!isGroupMenuMutation) return next();
  return requireRecipientRole(['staff', 'admin'])(req, res, next);
}

function requireTeacher(req, res, next) {
  return requireRecipientRole(['staff', 'admin'])(req, res, next);
}

function requireDiaryRead(req, res, next) {
  return requireRecipientRole(['staff', 'admin', 'student'])(req, res, next);
}

function requireDiaryWrite(req, res, next) {
  return requireRecipientRole(['staff', 'admin'])(req, res, next);
}

function requireAdmin(req, res, next) {
  return requireRecipientRole('admin')(req, res, next);
}

function requireRecipientRole(expectedRoles) {
  const allowedRoles = Array.isArray(expectedRoles)
    ? expectedRoles.map((role) => normalizeRole(role))
    : [normalizeRole(expectedRoles)];
  return (req, res, next) => authorizeRequestRole({
    req,
    res,
    next,
    authenticate: authenticateUser,
    allowedRoles,
    normalizeRole,
  });
}

function isStudentRecordOwner(auth, record) {
  return isRecordOwner(auth, record, ['studentId', 'admissionNumber', 'admissionNo']);
}

const STAFF_ACCESS_IDENTITY_PROJECTION = Object.freeze({
  _id: 1,
  employeeId: 1,
  id: 1,
});

const STAFF_GROUP_ACCESS_PROJECTION = Object.freeze({
  groupIds: 1,
  classTeacherIds: 1,
});

const STAFF_ASSIGNED_GROUP_PROJECTION = Object.freeze({
  students: 1,
  className: 1,
  name: 1,
});

async function staffAssignedGroupData(auth) {
  const staff = await findStaffForAccess(auth?.userId, {
    projection: STAFF_ACCESS_IDENTITY_PROJECTION,
  });
  if (!staff) return { studentIds: new Set(), classNames: new Set() };
  const staffId = String(staff.employeeId || staff._id || '').trim();
  const access = await staffAccessCollection.findOne(
    { staffId },
    { projection: STAFF_GROUP_ACCESS_PROJECTION },
  );
  const groupIds = [
    ...(Array.isArray(access?.groupIds) ? access.groupIds : []),
    ...(Array.isArray(access?.classTeacherIds) ? access.classTeacherIds : []),
  ].map((value) => String(value).trim()).filter(Boolean);
  if (groupIds.length === 0) return { studentIds: new Set(), classNames: new Set() };

  const objectIds = groupIds
    .filter((value) => ObjectId.isValid(value))
    .map((value) => new ObjectId(value));
  const selector = {
    $or: [
      { id: { $in: groupIds } },
      ...(objectIds.length ? [{ _id: { $in: objectIds } }] : []),
    ],
  };
  const [groups, classes] = await Promise.all([
    groupsCollection.find(selector, { projection: STAFF_ASSIGNED_GROUP_PROJECTION }).toArray(),
    classesCollection.find(selector, { projection: STAFF_ASSIGNED_GROUP_PROJECTION }).toArray(),
  ]);
  const identifiers = new Set();
  const classNames = new Set();
  for (const group of [...groups, ...classes]) {
    const className = String(group.className || group.name || '').trim();
    if (className) classNames.add(normalizedClassScope(className));
    for (const student of Array.isArray(group.students) ? group.students : []) {
      for (const value of [
        student?.id,
        student?._id,
        student?.studentId,
        student?.admissionNo,
        student?.admissionNumber,
        typeof student === 'string' ? student : '',
      ]) {
        if (value != null && String(value).trim()) identifiers.add(String(value).trim());
      }
    }
  }
  return { studentIds: identifiers, classNames };
}

async function staffAssignedStudentIds(auth) {
  return (await staffAssignedGroupData(auth)).studentIds;
}

function normalizedClassScope(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

async function staffAssignedClassNames(auth) {
  const { studentIds, classNames } = await staffAssignedGroupData(auth);
  const names = new Set(classNames);
  if (studentIds.size > 0) {
    const identifiers = [...studentIds];
    const students = await studentInfoCollection.find({
      $or: [
        { studentId: { $in: identifiers } },
        { admissionNumber: { $in: identifiers } },
      ],
    }, { projection: { className: 1 } }).toArray();
    for (const student of students) {
      const className = String(student.className || '').trim();
      if (className) names.add(normalizedClassScope(className));
    }
  }
  return names;
}

async function staffHasAssignedClass(auth, className) {
  const requestedClass = normalizedClassScope(className);
  if (!requestedClass) return false;
  return (await staffAssignedClassNames(auth)).has(requestedClass);
}

function studentIsInAssignedGroups(student, identifiers) {
  return [
    student?.id,
    student?._id,
    student?.studentId,
    student?.admissionNo,
    student?.admissionNumber,
  ].some((value) => value != null && identifiers.has(String(value).trim()));
}

async function studentHasGroupAccess(auth, group) {
  const userId = String(auth?.userId || '').trim();
  if (!userId || !group) return false;
  const student = await studentInfoCollection.findOne({
    $or: [{ studentId: userId }, { admissionNumber: userId }],
  }, { projection: { _id: 1, studentId: 1, admissionNumber: 1 } });
  if (!student) return false;
  const identityValues = [
    userId,
    student.studentId,
    student.admissionNumber,
    student._id?.toString(),
  ].filter(Boolean).map((value) => String(value));
  return (Array.isArray(group.students) ? group.students : []).some((entry) =>
    [entry?.id, entry?._id, entry?.studentId, entry?.admissionNumber]
      .some((value) => value != null && identityValues.includes(String(value))) ||
    (typeof entry === 'string' && identityValues.includes(entry)),
  );
}

async function findAccessGroupByReference(groupId) {
  const projection = { _id: 1, id: 1, name: 1, students: 1 };
  return await findGroupByReference(groupId, { projection }) ||
    await classesCollection.findOne(ObjectId.isValid(groupId)
      ? { _id: new ObjectId(groupId) }
      : { id: groupId }, { projection });
}

function requireGroupAccess(req, res, next) {
  return requireRecipientRole(['admin', 'staff', 'student'])(req, res, (error) => {
    if (error) return next(error);
    void (async () => {
      const role = normalizeRole(req.auth.role);
      const requestedId = String(req.params.groupId || '').trim();
      if (role === 'admin') return next();
      if (!requestedId || requestedId.toLowerCase() === 'unknown') {
        return res.status(403).json({ message: 'You do not have access to this group.' });
      }
      await connectMongo();
      const group = await findAccessGroupByReference(requestedId);
      if (!group) return res.status(404).json({ message: 'Group not found.' });

      if (role === 'student') {
        if (!(await studentHasGroupAccess(req.auth, group))) {
          return res.status(403).json({ message: 'You do not have access to this group.' });
        }
        return next();
      }

      const staff = await findStaffForAccess(req.auth.userId, {
        projection: STAFF_ACCESS_IDENTITY_PROJECTION,
      });
      if (!staff) {
        return res.status(403).json({ message: 'Staff access record not found.' });
      }
      const staffId = staff.employeeId || staff._id.toString();
      const access = await staffAccessCollection.findOne(
        { staffId },
        { projection: STAFF_GROUP_ACCESS_PROJECTION },
      );
      const allowedIds = [
        ...(Array.isArray(access?.groupIds) ? access.groupIds : []),
        ...(Array.isArray(access?.classTeacherIds) ? access.classTeacherIds : []),
      ].map((value) => String(value).trim());
      const groupIdentifiers = [requestedId, group.id, group._id?.toString()]
        .filter(Boolean).map((value) => String(value));
      if (!groupIdentifiers.some((identifier) => allowedIds.includes(identifier))) {
        return res.status(403).json({ message: 'You do not have access to this group.' });
      }
      return next();
    })().catch((error) => {
      console.error('Group access check failed:', error);
      return res.status(500).json({ message: 'Unable to verify group access.' });
    });
  });
}

function requireCampaignReader(req, res, next) {
  return requireRecipientRole(['student', 'staff'])(req, res, next);
}

function requirePtmReader(req, res, next) {
  return requireRecipientRole(['student', 'staff', 'admin'])(req, res, next);
}

app.use('/api/groups', requireTeacherMutation);
app.use('/api/groups/:groupId', requireGroupAccess);

function sanitizeStudentCampaignForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || '',
    title: doc.title || '',
    description: doc.description || '',
    type: doc.type || 'Campaign',
    className: doc.className || '',
    startDate: doc.startDate || null,
    endDate: doc.endDate || null,
    instructions: doc.instructions || '',
    imageUrl: doc.imageUrl || '',
    status: doc.status || 'Active',
    createdBy: doc.createdBy || '',
    createdAt: doc.createdAt || null,
  };
}

app.get('/api/student-campaigns', requireCampaignReader, async (req, res) => {
  try {
    await connectMongo();
    const now = new Date().toISOString();
    const filter = { status: 'Active', startDate: { $lte: now }, endDate: { $gte: now } };
    if ((req.auth.role || '').toLowerCase() === 'student') {
      const student = await studentInfoCollection.findOne(
        { $or: [{ studentId: req.auth.userId }, { admissionNumber: req.auth.userId }] },
        { projection: { className: 1, section: 1 } },
      );
      const className = [student?.className, student?.section].filter(Boolean).join('-');
      filter.$or = [{ className: '' }, { className: className }];
    }
    const campaigns = await studentCampaignCollection.find(filter).sort({ createdAt: -1, _id: -1 }).toArray();
    const visibleCampaigns = (req.auth.role || '').toLowerCase() === 'staff'
      ? await staffAssignedClassNames(req.auth).then((classNames) =>
        campaigns.filter((campaign) =>
          !String(campaign.className || '').trim() ||
          classNames.has(normalizedClassScope(campaign.className)),
        ),
      )
      : campaigns;
    return res.json({ success: true, data: visibleCampaigns.map(sanitizeStudentCampaignForResponse) });
  } catch (error) {
    console.error('GET /api/student-campaigns failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load campaigns.' });
  }
});

app.post('/api/student-campaigns', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim();
    const type = String(body.type || '').trim();
    const className = String(body.className || '').trim();
    const startDate = String(body.startDate || '').trim();
    const endDate = String(body.endDate || '').trim();
    if (!title || !description || !type || !className || !startDate || !endDate) {
      return res.status(422).json({ message: 'Title, description, type, class, and dates are required.' });
    }
    if (!(await staffHasAssignedClass(req.auth, className))) {
      return res.status(403).json({ message: 'You may only publish campaigns for your assigned classes.' });
    }
    if (Number.isNaN(Date.parse(startDate)) || Number.isNaN(Date.parse(endDate)) || Date.parse(endDate) < Date.parse(startDate)) {
      return res.status(422).json({ message: 'Please provide a valid date range.' });
    }
    const document = {
      title, description, type, className, startDate, endDate,
      instructions: String(body.instructions || '').trim(),
      imageUrl: String(body.imageUrl || '').trim(),
      status: 'Active',
      createdBy: String(req.auth.userId || '').trim(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const result = await studentCampaignCollection.insertOne(document);
    return res.status(201).json({ success: true, data: sanitizeStudentCampaignForResponse(await studentCampaignCollection.findOne({ _id: result.insertedId })) });
  } catch (error) {
    console.error('POST /api/student-campaigns failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to save campaign.' });
  }
});

function sanitizePtmForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || '',
    title: doc.title || '',
    message: doc.message || '',
    className: doc.className || '',
    section: doc.section || '',
    date: doc.date || '',
    time: doc.time || '',
    venue: doc.venue || '',
    instructions: doc.instructions || '',
    imageUrl: doc.imageUrl || '',
    status: doc.status || 'Active',
    createdBy: doc.createdBy || '',
    createdAt: doc.createdAt || null,
  };
}

app.get('/api/student-ptm', requirePtmReader, async (req, res) => {
  try {
    await connectMongo();
    const filter = { status: { $ne: 'Cancelled' } };
    if ((req.auth.role || '').toLowerCase() === 'student') {
      const student = await studentInfoCollection.findOne({
        $or: [{ studentId: req.auth.userId }, { admissionNumber: req.auth.userId }],
      }, { projection: { className: 1, section: 1 } });
      if (!student?.className || !student?.section) {
        return res.status(422).json({ message: 'Student class and section are not available.' });
      }
      filter.$or = [
        { className: '' },
        { className: String(student.className).trim(), section: String(student.section).trim() },
      ];
    }
    const records = await studentPtmCollection.find(filter).sort({ createdAt: -1, _id: -1 }).toArray();
    const visibleRecords = (req.auth.role || '').toLowerCase() === 'staff'
      ? await staffAssignedClassNames(req.auth).then((classNames) =>
        records.filter((record) =>
          classNames.has(normalizedClassScope(record.className)),
        ),
      )
      : records;
    return res.json({ success: true, data: visibleRecords.map(sanitizePtmForResponse) });
  } catch (error) {
    console.error('GET /api/student-ptm failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load PTMs.' });
  }
});

app.post('/api/student-ptm', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const message = String(body.message || '').trim();
    const className = String(body.className || '').trim();
    const section = String(body.section || '').trim();
    const date = String(body.date || '').trim();
    const time = String(body.time || '').trim();
    const venue = String(body.venue || '').trim();
    if (!title || !message || !className || !section || !date || !time || !venue) {
      return res.status(422).json({ message: 'Title, message, class, section, date, time, and venue are required.' });
    }
    if (!(await staffHasAssignedClass(req.auth, className))) {
      return res.status(403).json({ message: 'You may only publish PTMs for your assigned classes.' });
    }
    if (Number.isNaN(Date.parse(date))) {
      return res.status(422).json({ message: 'Please provide a valid PTM date.' });
    }
    const now = new Date().toISOString();
    const document = {
      title,
      message,
      className,
      section,
      date,
      time,
      venue,
      instructions: String(body.instructions || '').trim(),
      imageUrl: String(body.imageUrl || '').trim(),
      status: 'Active',
      createdBy: String(req.auth.userId || '').trim(),
      createdAt: now,
      updatedAt: now,
    };
    const result = await studentPtmCollection.insertOne(document);
    return res.status(201).json({ success: true, data: sanitizePtmForResponse(await studentPtmCollection.findOne({ _id: result.insertedId })) });
  } catch (error) {
    console.error('POST /api/student-ptm failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to publish PTM.' });
  }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});
app.post('/api/messages/admin', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const subject = String(body.subject || '').trim();
    const message = String(body.message || '').trim();
    const messageType = String(body.messageType || '').trim();
    const sendToStudents = body.sendToStudents === true;
    const sendToStaff = body.sendToStaff === true;
    if (!subject || !message || !messageType) {
      return res.status(422).json({ message: 'Subject, message, and message type are required.' });
    }
    if (!sendToStudents && !sendToStaff) {
      return res.status(422).json({ message: 'At least one recipient is required.' });
    }
    const senderId = String(req.auth.userId || '').trim();
    const senderName = senderId;
    const recipientUsername = String(body.recipientUsername || '').trim();
    const now = new Date().toISOString();
    const recipientRoles = [
      ...(sendToStudents ? ['student'] : []),
      ...(sendToStaff ? ['staff'] : []),
    ];
    const documents = recipientRoles.map((recipientRole) => ({
      subject,
      title: subject,
      message,
      content: message,
      messageType,
      category: messageType,
      senderId,
      senderName,
      senderRole: 'admin',
      recipientId: recipientUsername,
      recipientUsername,
      recipientRole,
      groupId: body.groupId ? String(body.groupId).trim() : '',
      groupName: String(body.groupName || 'All Groups').trim() || 'All Groups',
      read: false,
      isViewed: false,
      createdAt: now,
      updatedAt: now,
    }));
    const result = await studentMessagesCollection.insertMany(documents);
    const firstId = result.insertedIds[0];
    const saved = await studentMessagesCollection.findOne({ _id: firstId });
    return res.status(201).json({ success: true, message: 'Message sent successfully.', data: sanitizeStudentMessageForResponse(saved) });
  } catch (error) {
    console.error('POST /api/messages/admin failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to send message.' });
  }
});

app.post('/api/messages/staff', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const subject = String(req.body?.subject || '').trim();
    const message = String(req.body?.message || '').trim();
    const groupName = String(req.body?.groupName || 'All Groups').trim() || 'All Groups';
    if (!subject || !message) {
      return res.status(422).json({ message: 'Subject and message are required.' });
    }
    const senderId = String(req.auth.userId || '').trim();
    const now = new Date().toISOString();
    const document = {
      subject,
      title: subject,
      message,
      content: message,
      messageType: String(req.body?.messageType || 'General').trim(),
      category: String(req.body?.messageType || 'General').trim(),
      senderId,
      senderName: senderId,
      senderRole: 'staff',
      recipientId: String(req.body?.recipientId || '').trim(),
      recipientUsername: String(req.body?.recipientUsername || req.body?.recipientId || '').trim(),
      recipientRole: String(req.body?.recipientRole || '').trim().toLowerCase(),
      read: false,
      isViewed: false,
      groupId: req.body?.groupId ? String(req.body.groupId).trim() : '',
      groupName,
      createdAt: now,
      updatedAt: now,
    };
    const result = await studentMessagesCollection.insertOne(document);
    const saved = await studentMessagesCollection.findOne({ _id: result.insertedId });
    return res.status(201).json({ success: true, message: 'Message sent successfully.', data: sanitizeStudentMessageForResponse(saved) });
  } catch (error) {
    console.error('POST /api/messages/staff failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to send message.' });
  }
});

async function getAdminMessagesForRecipient(req, res, role) {
  try {
    await connectMongo();
    const profileProjection = { groupId: 1, groupName: 1, className: 1, class: 1 };
    const user = await findCredentialByUserId(req.auth.userId, role, {
      projection: profileProjection,
    });
    const profile = role === 'student'
      ? await studentInfoCollection.findOne(
        { studentId: req.auth.userId },
        { projection: profileProjection },
      )
      : await employeeInfoCollection.findOne(
        { $or: [{ employeeId: req.auth.userId }, { staffId: req.auth.userId }] },
        { projection: profileProjection },
      );
    const groupValues = [
      user?.groupId, user?.groupName, user?.className, user?.class,
      profile?.groupId, profile?.groupName, profile?.className, profile?.class,
    ].filter((value) => value).map((value) => String(value));
    const groupFilter = groupValues.length
      ? { $or: [{ groupId: null }, { groupId: '' }, { groupId: { $in: groupValues } }] }
      : { $or: [{ groupId: null }, { groupId: '' }] };
    const recipientField = role === 'student' ? 'sendToStudents' : 'sendToStaff';
    const messages = await groupMessagesCollection.find({
      senderRole: 'admin',
      [recipientField]: true,
      ...groupFilter,
    }, { projection: ADMIN_MESSAGE_PROJECTION }).sort({ createdAt: -1 }).toArray();
    return res.json({ success: true, data: messages.map(sanitizeAdminMessageForResponse) });
  } catch (error) {
    console.error(`GET /api/messages/${role} failed:`, error);
    return res.status(500).json({ success: false, message: 'Unable to load messages.' });
  }
}

app.get('/api/messages/student', requireRecipientRole('student'), (req, res) => getAdminMessagesForRecipient(req, res, 'student'));

app.get('/api/campaign-performance', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const students = await studentInfoCollection.find({ role: { $in: ['student', 'Student', ''] } }).toArray();
    return res.json(buildCampaignPerformance(students));
  } catch (error) {
    console.error('GET /api/campaign-performance failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load class performance.' });
  }
});

function sanitizeStudentRequestForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || '',
    studentUsername: doc.studentUsername || doc.username || '',
    studentId: doc.studentId || '',
    studentName: doc.studentName || '',
    requestType: doc.requestType || doc.type || 'Other Student Request',
    title: doc.title || doc.subject || '',
    description: doc.description || doc.details || '',
    createdAt: doc.createdAt || null,
    status: doc.status || 'Pending',
  };
}

app.post('/api/student-requests', requireRecipientRole('student'), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const requestType = String(body.requestType || '').trim();
    const title = String(body.title || body.subject || '').trim();
    const description = String(body.description || body.details || '').trim();
    if (!requestType || !title || !description) {
      return res.status(422).json({ message: 'Request type, title, and details are required.' });
    }
    const studentId = String(req.auth.userId || '').trim();
    const [user, profile] = await Promise.all([
      findCredentialByUserId(studentId, 'student'),
      studentInfoCollection.findOne({ $or: [{ studentId }, { admissionNumber: studentId }] }),
    ]);
    const studentName = String(profile?.name || user?.name || user?.fullName || user?.email || studentId).split('@')[0];
    const now = new Date().toISOString();
    const document = {
      studentUsername: studentId,
      studentId,
      studentName,
      requestType,
      title,
      subject: title,
      description,
      details: description,
      status: 'Pending',
      createdAt: now,
      updatedAt: now,
    };
    const result = await studentRequestsCollection.insertOne(document);
    const saved = await studentRequestsCollection.findOne({ _id: result.insertedId });
    return res.status(201).json({ success: true, message: 'Request submitted successfully.', data: sanitizeStudentRequestForResponse(saved) });
  } catch (error) {
    console.error('POST /api/student-requests failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to save student request.' });
  }
});

app.get('/api/student-requests/pending', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const assignedStudentIds = await staffAssignedStudentIds(req.auth);
    if (assignedStudentIds.size === 0) {
      return res.status(403).json({ message: 'No assigned student requests are available.' });
    }
    const requests = await studentRequestsCollection.find({ status: 'Pending' }).sort({ createdAt: -1, _id: -1 }).toArray();
    const visibleRequests = requests.filter((request) =>
      [request.studentId, request.studentUsername]
        .some((value) => value != null && assignedStudentIds.has(String(value).trim())),
    );
    return res.json({ success: true, data: visibleRequests.map(sanitizeStudentRequestForResponse) });
  } catch (error) {
    console.error('GET /api/student-requests/pending failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load student requests.' });
  }
});

app.patch('/api/student-requests/:id/status', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const status = String(req.body?.status || '').trim();
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(422).json({ message: 'Status must be Approved or Rejected.' });
    }
    const selector = ObjectId.isValid(req.params.id)
      ? { _id: new ObjectId(req.params.id) }
      : { id: req.params.id };
    const request = await studentRequestsCollection.findOne(selector);
    if (!request) return res.status(404).json({ message: 'Student request not found.' });
    const assignedStudentIds = await staffAssignedStudentIds(req.auth);
    if (![request.studentId, request.studentUsername]
      .some((value) => value != null && assignedStudentIds.has(String(value).trim()))) {
      return res.status(403).json({ message: 'You may only manage requests from students in your assigned groups.' });
    }
    const result = await studentRequestsCollection.updateOne(selector, {
      $set: {
        status,
        updatedAt: new Date().toISOString(),
        approvedBy: req.auth.userId,
        approvedAt: status === 'Approved' ? new Date().toISOString() : null,
      },
    });
    if (!result.matchedCount) return res.status(404).json({ message: 'Student request not found.' });
    return res.json({ success: true, data: sanitizeStudentRequestForResponse(await studentRequestsCollection.findOne(selector)) });
  } catch (error) {
    console.error('PATCH /api/student-requests/:id/status failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to update student request.' });
  }
});

function sanitizeStudentMessageForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || '',
    subject: doc.subject || doc.title || '',
    title: doc.title || doc.subject || '',
    message: doc.message || doc.content || '',
    content: doc.content || doc.message || '',
    messageType: doc.messageType || doc.category || 'General',
    category: doc.category || doc.messageType || 'General',
    senderId: doc.senderId || doc.studentId || '',
    senderName: doc.senderName || 'Student',
    senderEmail: doc.senderEmail || '',
    senderRole: doc.senderRole || 'student',
    studentId: doc.studentId || doc.senderId || '',
    studentName: doc.studentName || doc.senderName || 'Student',
    recipientId: doc.recipientId || '',
    recipientLabel: doc.recipientLabel || doc.groupName || '',
    groupId: doc.groupId || '',
    groupName: doc.groupName || '',
    isViewed: doc.isViewed === true || doc.read === true,
    read: doc.read === true || doc.isViewed === true,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || doc.createdAt || null,
  };
}

const INBOX_MESSAGE_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  subject: 1,
  title: 1,
  message: 1,
  content: 1,
  messageType: 1,
  category: 1,
  senderId: 1,
  studentId: 1,
  senderName: 1,
  senderEmail: 1,
  senderRole: 1,
  studentName: 1,
  recipientId: 1,
  recipientLabel: 1,
  groupId: 1,
  groupName: 1,
  isViewed: 1,
  read: 1,
  createdAt: 1,
  updatedAt: 1,
});

function normalizedMessageRole(role) {
  const value = String(role || '').trim().toLowerCase();
  if (value === 'administrator') return 'admin';
  if (value === 'teacher') return 'staff';
  return value;
}

function messageRecipientFilter(req) {
  const userId = String(req.auth.userId || '').trim();
  const role = normalizedMessageRole(req.auth.role);
  const roleValues = role === 'admin'
    ? ['admin', 'administrator', '']
    : role === 'staff'
    ? ['staff', 'teacher', '']
    : ['student', 'students', ''];
  return {
    $or: [
      { recipientId: userId },
      { recipientUsername: userId },
      { recipientId: '', recipientRole: { $in: roleValues } },
      { recipientId: null, recipientRole: { $in: roleValues } },
    ],
  };
}

app.get('/api/messages/inbox', requirePtmReader, async (req, res) => {
  try {
    await connectMongo();
    const role = normalizedMessageRole(req.auth.role);
    const profile = role === 'student'
      ? await studentInfoCollection.findOne({ $or: [{ studentId: req.auth.userId }, { admissionNumber: req.auth.userId }] })
      : await employeeInfoCollection.findOne({ $or: [{ employeeId: req.auth.userId }, { staffId: req.auth.userId }] });
    const groupValues = [
      profile?.groupId,
      profile?.groupName,
      profile?.className,
      profile?.class,
      [profile?.className, profile?.section].filter(Boolean).join('-'),
    ]
      .filter(Boolean).map((value) => String(value));
    const currentUserId = String(req.auth.userId || '').trim();
    const recipientScope = {
      $or: [
        messageRecipientFilter(req),
        ...(role === 'student' ? [{ senderId: currentUserId }] : []),
      ],
    };
    const recipientField = role === 'student' ? 'sendToStudents' : 'sendToStaff';
    const legacyFilter = {
      senderRole: { $in: ['admin', 'staff', 'teacher'] },
      [recipientField]: true,
      $or: [
        { groupId: null },
        { groupId: '' },
        ...(groupValues.length ? [{ groupId: { $in: groupValues } }, { groupName: { $in: groupValues } }] : []),
      ],
    };
    const [direct, legacy] = await Promise.all([
      studentMessagesCollection.find({
        $and: [
          recipientScope,
          {
            $or: [
              { recipientId: currentUserId },
              { recipientUsername: currentUserId },
              { senderId: currentUserId },
              { groupId: null },
              { groupId: '' },
              { groupName: null },
              { groupName: '' },
              ...groupValues.map((value) => ({ groupId: value })),
              ...groupValues.map((value) => ({ groupName: value })),
            ],
          },
        ],
      }, { projection: INBOX_MESSAGE_PROJECTION }).toArray(),
      groupMessagesCollection.find(legacyFilter, { projection: INBOX_MESSAGE_PROJECTION }).toArray(),
    ]);
    const messages = [...direct, ...legacy]
      .map((message) => sanitizeStudentMessageForResponse(message))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return res.json({ success: true, data: messages });
  } catch (error) {
    console.error('GET /api/messages/inbox failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load messages.' });
  }
});

app.patch('/api/messages/:id/read', requirePtmReader, async (req, res) => {
  try {
    await connectMongo();
    const selector = { _id: new ObjectId(req.params.id), ...messageRecipientFilter(req) };
    const result = await studentMessagesCollection.updateOne(selector, {
      $set: { read: true, isViewed: true, updatedAt: new Date().toISOString() },
    });
    if (!result.matchedCount) return res.status(404).json({ message: 'Message not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('PATCH /api/messages/:id/read failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to mark message as read.' });
  }
});

app.post('/api/messages/student-message', requireRecipientRole('student'), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const subject = String(body.subject || body.title || '').trim();
    const message = String(body.message || body.content || '').trim();
    const groupId = String(body.groupId || '').trim();
    const groupName = String(body.groupName || '').trim();
    if (!subject || !message) {
      return res.status(422).json({ message: 'Subject and message are required.' });
    }

    const studentId = String(req.auth.userId || '').trim();
    const [user, profile] = await Promise.all([
      findCredentialByUserId(studentId, 'student'),
      studentInfoCollection.findOne({ $or: [{ studentId }, { admissionNumber: studentId }] }),
    ]);
    const studentName = String(profile?.name || user?.name || user?.fullName || user?.email || 'Student').split('@')[0];
    const studentEmail = String(user?.email || req.auth.email || '').trim();
    const now = new Date().toISOString();
    const document = {
      studentId,
      studentName,
      senderId: studentId,
      senderName: studentId,
      senderEmail: studentEmail,
      senderRole: 'student',
      recipientId: String(body.recipientId || '').trim(),
      recipientUsername: String(body.recipientUsername || body.recipientId || '').trim(),
      recipientRole: String(body.recipientRole || '').trim().toLowerCase(),
      recipientLabel: groupName,
      groupId,
      groupName,
      subject,
      title: subject,
      message,
      content: message,
      messageType: String(body.messageType || 'General').trim() || 'General',
      category: String(body.category || body.messageType || 'General').trim() || 'General',
      read: false,
      isViewed: false,
      createdAt: now,
      updatedAt: now,
    };
    const result = await studentMessagesCollection.insertOne(document);
    const saved = await studentMessagesCollection.findOne({ _id: result.insertedId });
    return res.status(201).json({
      success: true,
      message: 'Message sent successfully.',
      data: sanitizeStudentMessageForResponse(saved),
    });
  } catch (error) {
    console.error('POST /api/messages/student-message failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to save student message.' });
  }
});

app.get('/api/messages/student-message', requireRecipientRole('student'), async (req, res) => {
  try {
    await connectMongo();
    const studentId = String(req.auth.userId || '').trim();
    const messages = await studentMessagesCollection.find({ studentId }).sort({ createdAt: -1 }).toArray();
    return res.json({ success: true, data: messages.map(sanitizeStudentMessageForResponse) });
  } catch (error) {
    console.error('GET /api/messages/student-message failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load student messages.' });
  }
});

app.get('/api/messages/staff', requireRecipientRole(['staff', 'teacher']), (req, res) => getAdminMessagesForRecipient(req, res, 'staff'));
app.get('/api/messages/group/:groupId', requireRecipientRole('student'), async (req, res) => {
  try {
    await connectMongo();
    const groupId = String(req.params.groupId || '').trim();
    const messages = await groupMessagesCollection
      .find(
        { senderRole: 'admin', groupId: { $in: [groupId, null, ''] }, sendToStudents: true },
        { projection: ADMIN_MESSAGE_PROJECTION },
      )
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ success: true, data: messages.map(sanitizeAdminMessageForResponse) });
  } catch (_) {
    return res.status(500).json({ success: false, message: 'Unable to load group messages.' });
  }
});

function sanitizeDiaryForResponse(doc) {
  if (!doc) return null;
  return {
    _id: doc._id ? doc._id.toString() : '',
    id: doc._id ? doc._id.toString() : '',
    studentId: doc.studentId || '',
    studentName: doc.studentName || '',
    diaryId: doc.diaryId || '',
    groupId: doc.groupId || '',
    classId: doc.classId || doc.groupId || '',
    date: doc.diaryDate || doc.date || '',
    diaryDate: doc.diaryDate || doc.date || '',
    parentObservation: {
      wentToBedAt: doc.parentObservation?.wentToBedAt || '',
      gotUpAt: doc.parentObservation?.gotUpAt || '',
      brushedTeeth: doc.parentObservation?.brushedTeeth || '',
      didYoga: doc.parentObservation?.didYoga || '',
      breakfast: doc.parentObservation?.breakfast || '',
      homework: doc.parentObservation?.homework || '',
      assignmentCompletion: doc.parentObservation?.assignmentCompletion || '',
      helpfulAtHome: doc.parentObservation?.helpfulAtHome || '',
      respectfulToElders: doc.parentObservation?.respectfulToElders || '',
      parentsRemark: doc.parentObservation?.parentsRemark || '',
    },
    studentObservation: {
      mood: doc.studentObservation?.mood || '',
    },
    teacherObservation: {
      punctuality: doc.teacherObservation?.punctuality || '',
      food: doc.teacherObservation?.food || '',
    },
    subjectFeedback: {
      subject: doc.subjectFeedback?.subject || '',
      completionOfDueAssignment: doc.subjectFeedback?.completionOfDueAssignment || '',
      performanceInClassToday: doc.subjectFeedback?.performanceInClassToday || '',
      note: doc.subjectFeedback?.note || '',
    },
    gkScore: doc.gkScore || '',
    area: doc.area || '',
    status: doc.status || '',
    diaryDetails: doc.diaryDetails || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const DIARY_PROJECTION = Object.freeze({
  _id: 1,
  studentId: 1,
  studentName: 1,
  diaryId: 1,
  groupId: 1,
  classId: 1,
  diaryDate: 1,
  date: 1,
  'parentObservation.wentToBedAt': 1,
  'parentObservation.gotUpAt': 1,
  'parentObservation.brushedTeeth': 1,
  'parentObservation.didYoga': 1,
  'parentObservation.breakfast': 1,
  'parentObservation.homework': 1,
  'parentObservation.assignmentCompletion': 1,
  'parentObservation.helpfulAtHome': 1,
  'parentObservation.respectfulToElders': 1,
  'parentObservation.parentsRemark': 1,
  'studentObservation.mood': 1,
  'teacherObservation.punctuality': 1,
  'teacherObservation.food': 1,
  'subjectFeedback.subject': 1,
  'subjectFeedback.completionOfDueAssignment': 1,
  'subjectFeedback.performanceInClassToday': 1,
  'subjectFeedback.note': 1,
  gkScore: 1,
  area: 1,
  status: 1,
  diaryDetails: 1,
  createdAt: 1,
  updatedAt: 1,
});

function diaryStudentMatch(student, studentId) {
  const values = [student?.id, student?._id, student?.studentId, student?.admissionNo, student?.admissionNumber]
    .filter((value) => value != null && String(value).trim())
    .map((value) => String(value).trim());
  return values.includes(studentId);
}

async function staffHasGroupAccess(auth, requestedGroupId, group) {
  const staff = await findStaffForAccess(auth?.userId, {
    projection: STAFF_ACCESS_IDENTITY_PROJECTION,
  });
  if (!staff) return false;
  const staffId = String(staff.employeeId || staff._id || '').trim();
  const access = staffId
    ? await staffAccessCollection.findOne(
      { staffId },
      { projection: STAFF_GROUP_ACCESS_PROJECTION },
    )
    : null;
  const allowedIds = [
    ...(Array.isArray(access?.groupIds) ? access.groupIds : []),
    ...(Array.isArray(access?.classTeacherIds) ? access.classTeacherIds : []),
  ].map((value) => String(value).trim()).filter(Boolean);
  const groupIds = [requestedGroupId, group?.id, group?._id?.toString()]
    .filter(Boolean).map((value) => String(value));
  return groupIds.some((id) => allowedIds.includes(id));
}

app.get('/api/diary', requireDiaryRead, async (req, res) => {
  try {
    const groupId = String(req.query.groupId || '').trim();
    const date = String(req.query.date || '').trim();
    if (!groupId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(422).json({ message: 'groupId and a valid date are required.' });
    }
    const group = await findAccessGroupByReference(groupId);
    if (!group) return res.status(404).json({ message: 'Group not found.' });
    if (req.auth.role === 'staff' &&
        !(await staffHasGroupAccess(req.auth, groupId, group))) {
      return res.status(403).json({ message: 'You do not have access to this group.' });
    }
    const filter = { groupId, date };
    if ((req.auth.role || '').toLowerCase() === 'student') {
      const identifiers = await studentAttendanceIdentifiers(req.auth);
      if (!identifiers.length) {
        return res.status(403).json({ message: 'Student profile not found.' });
      }
      filter.studentId = { $in: identifiers };
    }
    filter.diaryDate = filter.date;
    delete filter.date;
    const records = await diaryCollection
      .find(filter, { projection: DIARY_PROJECTION })
      .sort({ studentName: 1 })
      .toArray();
    return res.json({ success: true, data: records.map(sanitizeDiaryForResponse) });
  } catch (error) {
    console.error('GET /api/diary failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load diary observations.' });
  }
});

app.get('/api/diary/student', requireDiaryRead, async (req, res) => {
  try {
    if ((req.auth.role || '').toLowerCase() !== 'student') {
      return res.status(403).json({ message: 'This endpoint is for student diary reads.' });
    }
    const date = String(req.query.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(422).json({ message: 'A valid date is required.' });
    }
    await connectMongo();
    const userId = String(req.auth.userId || '').trim();
    const profile = await studentInfoCollection.findOne({
      $or: [{ studentId: userId }, { admissionNumber: userId }],
    }, { projection: { _id: 1, studentId: 1, admissionNumber: 1 } });
    const studentIds = [
      userId,
      profile?.studentId,
      profile?.admissionNumber,
      profile?._id?.toString(),
    ].filter((value) => value).map((value) => String(value));
    const [studentRecords, staffRecords] = await Promise.all([
      studentDiaryCollection.find(
        { studentId: { $in: studentIds }, diaryDate: date },
        { projection: DIARY_PROJECTION },
      ).toArray(),
      diaryCollection.find(
        { studentId: { $in: studentIds }, diaryDate: date },
        { projection: DIARY_PROJECTION },
      ).toArray(),
    ]);
    const recordsByKey = new Map(
      staffRecords.map((record) => [`${record.studentId}:${record.diaryDate || record.date}`, record]),
    );
    for (const studentRecord of studentRecords) {
      const key = `${studentRecord.studentId}:${studentRecord.diaryDate || studentRecord.date}`;
      const staffRecord = recordsByKey.get(key);
      recordsByKey.set(key, staffRecord
        ? { ...staffRecord, studentObservation: studentRecord.studentObservation }
        : studentRecord);
    }
    const records = [...recordsByKey.values()].sort((left, right) =>
      String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')),
    );
    return res.json({ success: true, data: records.map(sanitizeDiaryForResponse) });
  } catch (error) {
    console.error('GET /api/diary/student failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load student diary.' });
  }
});

app.get('/api/diary/student-observation/:id', requireDiaryRead, async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid diary record ID.' });
    }
    await connectMongo();
    const record = await studentDiaryCollection.findOne(
      { _id: new ObjectId(req.params.id) },
      { projection: DIARY_PROJECTION },
    );
    if (!record) return res.status(404).json({ message: 'Student observation not found.' });
    if (req.auth.role === 'student' &&
        !(await studentAttendanceIdentifiers(req.auth)).includes(String(record.studentId))) {
      return res.status(403).json({ message: 'Students may only view their own diary observations.' });
    }
    if (req.auth.role === 'staff') {
      const group = await findGroupByReference(record.groupId || record.classId);
      if (!group || !(await staffHasGroupAccess(req.auth, record.groupId || record.classId, group))) {
        return res.status(403).json({ message: 'You do not have access to this diary record.' });
      }
    }
    return res.json({ success: true, data: sanitizeDiaryForResponse(record) });
  } catch (error) {
    console.error('GET /api/diary/student-observation/:id failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load student observation.' });
  }
});

app.get('/api/diary/:id', requireDiaryRead, async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid diary record ID.' });
    }
    await connectMongo();
    const record = await diaryCollection.findOne(
      { _id: new ObjectId(req.params.id) },
      { projection: DIARY_PROJECTION },
    );
    if (!record) return res.status(404).json({ message: 'Diary observation not found.' });
    if (req.auth.role === 'student' &&
        !(await studentAttendanceIdentifiers(req.auth)).includes(String(record.studentId))) {
      return res.status(403).json({ message: 'Students may only view their own diary observations.' });
    }
    if (req.auth.role === 'staff') {
      const group = await findGroupByReference(record.groupId || record.classId);
      if (!group || !(await staffHasGroupAccess(req.auth, record.groupId || record.classId, group))) {
        return res.status(403).json({ message: 'You do not have access to this diary record.' });
      }
    }
    return res.json({ success: true, data: sanitizeDiaryForResponse(record) });
  } catch (error) {
    console.error('GET /api/diary/:id failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load diary observation.' });
  }
});

app.post('/api/diary', requireDiaryWrite, async (req, res) => {
  try {
    const body = req.body || {};
    const studentId = String(body.studentId || '').trim();
    const groupId = String(body.groupId || body.classId || '').trim();
    const date = String(body.date || '').trim();
    const observation = body.parentObservation || {};
    const required = [
      ['studentId', studentId],
      ['groupId', groupId],
      ['date', date],
      ['wentToBedAt', observation.wentToBedAt],
      ['gotUpAt', observation.gotUpAt],
      ['brushedTeeth', observation.brushedTeeth],
      ['didYoga', observation.didYoga],
      ['breakfast', observation.breakfast],
      ['homework', observation.homework],
      ['assignmentCompletion', observation.assignmentCompletion],
      ['helpfulAtHome', observation.helpfulAtHome],
      ['respectfulToElders', observation.respectfulToElders],
    ];
    const hasParentObservation = body.parentObservation != null;
    if ((hasParentObservation && required.some(([, value]) => !String(value || '').trim())) ||
        (!hasParentObservation && !body.studentObservation && !body.teacherObservation && !body.subjectFeedback && body.gkScore == null && body.area == null && body.status == null && body.diaryDetails == null) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(422).json({ message: 'All required parent observation fields must be provided.' });
    }

    const allowed = {
      brushedTeeth: ['once', 'twice'],
      didYoga: ['yes', 'no'],
      breakfast: ['had_breakfast', 'refused'],
      homework: ['completed', 'did_not_do'],
      assignmentCompletion: ['worked_independently', 'did_under_supervision', 'failed_to_do'],
      helpfulAtHome: ['very_much', 'sometimes', 'never'],
      respectfulToElders: ['very_much', 'sometimes', 'never'],
    };
    for (const [field, values] of Object.entries(allowed)) {
      if (!hasParentObservation) break;
      if (!values.includes(String(observation[field] || '').trim())) {
        return res.status(422).json({ message: `Invalid value for ${field}.` });
      }
    }

    await connectMongo();
    const group = await findAccessGroupByReference(groupId);
    if (!group) return res.status(404).json({ message: 'Group not found.' });
    if (req.auth.role === 'staff' &&
        !(await staffHasGroupAccess(req.auth, groupId, group))) {
      return res.status(403).json({ message: 'You do not have access to this group.' });
    }
    const groupStudent = (Array.isArray(group?.students) ? group.students : [])
      .find((student) => diaryStudentMatch(student, studentId));
    if (!groupStudent) return res.status(403).json({ message: 'Student is not a member of this group.' });
    const directoryStudent = await studentInfoCollection.findOne({
      $or: [{ studentId }, { admissionNumber: studentId }],
    });
    const studentRecord = directoryStudent || groupStudent;

    const now = new Date().toISOString();
    const diaryId = String(body.diaryId || `${groupId}:${studentId}:${date}`).trim();
    const existing = await diaryCollection.findOne({
      studentId,
      $or: [{ diaryDate: date }, { date }],
    }, { projection: { _id: 1 } });
    const document = {
      studentId,
      studentName: String(studentRecord.name || '').trim(),
      diaryId,
      groupId,
      classId: groupId,
      date,
      diaryDate: date,
      updatedAt: now,
    };
    if (hasParentObservation) {
      document.parentObservation = {
        wentToBedAt: String(observation.wentToBedAt).trim(),
        gotUpAt: String(observation.gotUpAt).trim(),
        brushedTeeth: String(observation.brushedTeeth).trim(),
        didYoga: String(observation.didYoga).trim(),
        breakfast: String(observation.breakfast).trim(),
        homework: String(observation.homework).trim(),
        assignmentCompletion: String(observation.assignmentCompletion).trim(),
        helpfulAtHome: String(observation.helpfulAtHome).trim(),
        respectfulToElders: String(observation.respectfulToElders).trim(),
        parentsRemark: String(observation.parentsRemark || '').trim(),
      };
    }
    if (body.studentObservation) {
      document.studentObservation = {
        mood: String(body.studentObservation.mood || '').trim(),
      };
    }
    if (body.teacherObservation) {
      document.teacherObservation = {
        punctuality: String(body.teacherObservation.punctuality || '').trim(),
        food: String(body.teacherObservation.food || '').trim(),
      };
    }
    if (body.subjectFeedback) {
      document.subjectFeedback = {
        subject: String(body.subjectFeedback.subject || '').trim(),
        completionOfDueAssignment: String(body.subjectFeedback.completionOfDueAssignment || '').trim(),
        performanceInClassToday: String(body.subjectFeedback.performanceInClassToday || '').trim(),
        note: String(body.subjectFeedback.note || '').trim(),
      };
    }
    if (body.gkScore != null) document.gkScore = String(body.gkScore).trim();
    if (body.area != null) document.area = String(body.area).trim();
    if (body.status != null) document.status = String(body.status).trim();
    if (body.diaryDetails != null) document.diaryDetails = String(body.diaryDetails).trim();

    const diaryFilter = existing ? { _id: existing._id } : { studentId, diaryDate: date };
    await diaryCollection.updateOne(
      diaryFilter,
      { $set: document, $setOnInsert: { createdAt: now } },
      { upsert: true },
    );
    const saved = await diaryCollection.findOne(
      { studentId, diaryDate: date },
      { projection: DIARY_PROJECTION },
    );
    return res.status(200).json({ success: true, message: 'Parent observations saved successfully.', data: sanitizeDiaryForResponse(saved) });
  } catch (error) {
    console.error('POST /api/diary failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to save parent observations.' });
  }
});

app.post('/api/diary/student-observation', requireRecipientRole('student'), async (req, res) => {
  try {
    const body = req.body || {};
    await connectMongo();
    const authIds = await studentAttendanceIdentifiers(req.auth);
    if (!authIds.length) return res.status(403).json({ message: 'Student profile not found.' });
    const studentId = authIds[1] || authIds[0];
    const groupId = String(body.groupId || body.classId || '').trim();
    const classId = String(body.classId || groupId).trim();
    const diaryId = String(body.diaryId || '').trim();
    const date = String(body.date || '').trim();
    const mood = String(body.mood || '').trim();
    const moods = ['exciting', 'happy', 'lazy', 'sad', 'angry'];
    if (!studentId || !groupId || !classId || !diaryId ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || !moods.includes(mood)) {
      return res.status(422).json({ message: 'studentId, diaryId, groupId, date, and a valid mood are required.' });
    }

    await connectMongo();
    const group = await findGroupByReference(groupId);
    if (!group) return res.status(404).json({ message: 'Group not found.' });
    const groupStudent = (Array.isArray(group.students) ? group.students : [])
      .find((student) => authIds.some((id) => diaryStudentMatch(student, id)));
    if (!groupStudent) return res.status(403).json({ message: 'Student is not a member of this group.' });

    const now = new Date().toISOString();
    await studentDiaryCollection.updateOne(
      { studentId, diaryId },
      {
        $set: {
          studentId,
          studentName: String(groupStudent.name || '').trim(),
          diaryId,
          classId,
          groupId,
          date,
          diaryDate: date,
          studentObservation: { mood },
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    const saved = await studentDiaryCollection.findOne(
      { studentId, diaryId },
      { projection: DIARY_PROJECTION },
    );
    return res.status(200).json({ success: true, message: 'Student observation saved.', data: sanitizeDiaryForResponse(saved) });
  } catch (error) {
    console.error('POST /api/diary/student-observation failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to save student observation.' });
  }
});

for (const method of ['put', 'patch', 'delete']) {
  app[method]('/api/diary', requireDiaryWrite, (_req, res) => {
    return res.status(405).json({ message: 'Use the diary create/update endpoint.' });
  });
  app[method]('/api/diary/:id', requireDiaryWrite, (_req, res) => {
    return res.status(405).json({ message: 'Use the diary create/update endpoint.' });
  });
}

let client;
let mongoInitialized = false;
let mainPageInfoCollection;
let imageBucket;
let usersCollection;
let studentCredentialsCollection;
let staffCredentialsCollection;
let adminCredentialsCollection;
let employeeInfoCollection;
let legacyStaffInfoCollection;
let groupsCollection;
let classesCollection;
let eventsCollection;
let legacyEventsCollection;
let todayInClassCollection;
let homeworkCollection;
let staffUploadHomeworkCollection;
let onlineAssignmentCollection;
let diaryCollection;
let studentDiaryCollection;
let groupMessagesCollection;
let studentMessagesCollection;
let studentRequestsCollection;
let studentCampaignCollection;
let studentPtmCollection;
let groupMessageCommentsCollection;
let classTimetableCollection;
let legacyClassTimetableCollection;
let studentInfoCollection;
let schoolHandbookCollection;
let eventCelebrationCollection;
let schoolResourcesCollection;
let classResourcesCollection;
let newsLetterCollection;
let announcementCollection;
let demographyCollection;
let libraryCollection;
let socialUrlCollection;
let classPhotosCollection;
let classNewsCollection;
let lessonPlansCollection;
let schoolNewsCollection;
let medicalEventCollection;
let staffLeaveCollection;
let staffRequestCollection;
let staffLeaveEntitlementsCollection;
let busGpsCollection;
let oneOnOneMeetingsCollection;
let gateRegisterCollection;
let employeeAttendanceCollection;
let studentAttendanceCollection;
let staffResourcesCollection;
let staffAccessCollection;

async function safeCreateIndex(collection, spec, options = {}) {
  try {
    await collection.createIndex(spec, options);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    const isDuplicateIndex = /already exists|same name as the requested index/i.test(message);
    if (!isDuplicateIndex) {
      throw error;
    }
  }
}

async function ensureIndexes(db) {
  await ensureStudentAttendanceUniqueness();
  await Promise.all([
    safeCreateIndex(groupsCollection, { id: 1 }, { sparse: true }),
    safeCreateIndex(classesCollection, { id: 1 }, { sparse: true }),
    safeCreateIndex(classesCollection, { schoolId: 1, id: 1 }, { sparse: true }),
    safeCreateIndex(usersCollection, { userId: 1 }, { sparse: true }),
    safeCreateIndex(usersCollection, { email: 1 }, { sparse: true }),
    safeCreateIndex(studentCredentialsCollection, { userId: 1 }, { unique: true }),
    safeCreateIndex(studentCredentialsCollection, { email: 1 }, { unique: true }),
    safeCreateIndex(staffCredentialsCollection, { userId: 1 }, { unique: true }),
    safeCreateIndex(staffCredentialsCollection, { email: 1 }, { unique: true }),
    safeCreateIndex(adminCredentialsCollection, { userId: 1 }, { unique: true }),
    safeCreateIndex(adminCredentialsCollection, { email: 1 }, { unique: true }),
    safeCreateIndex(employeeInfoCollection, { employeeId: 1 }, { sparse: true }),
    safeCreateIndex(employeeInfoCollection, { staffId: 1 }, { sparse: true }),
    safeCreateIndex(eventsCollection, { groupId: 1, startDate: 1 }),
    safeCreateIndex(todayInClassCollection, { groupId: 1, date: 1 }),
    safeCreateIndex(homeworkCollection, { groupId: 1, date: 1 }),
    safeCreateIndex(staffUploadHomeworkCollection, { schoolId: 1, createdAt: -1 }),
    safeCreateIndex(onlineAssignmentCollection, { groupId: 1, dueDate: -1 }),
    safeCreateIndex(diaryCollection, { studentId: 1, diaryDate: 1 }, { unique: true }),
    safeCreateIndex(studentDiaryCollection, { studentId: 1, diaryDate: 1 }, { unique: true }),
    safeCreateIndex(groupMessagesCollection, { groupId: 1, createdAt: -1 }),
    safeCreateIndex(studentMessagesCollection, { studentId: 1, createdAt: -1 }),
    safeCreateIndex(studentRequestsCollection, { status: 1, createdAt: -1 }),
    safeCreateIndex(studentPtmCollection, { className: 1, section: 1, createdAt: -1 }),
    safeCreateIndex(groupMessageCommentsCollection, { groupId: 1, messageId: 1, createdAt: 1 }),
    safeCreateIndex(classTimetableCollection, { groupId: 1, day: 1, startTime: 1 }),
    safeCreateIndex(
      studentInfoCollection,
      { studentId: 1 },
      { unique: true, sparse: true, collation: { locale: 'en', strength: 2 } },
    ),
    safeCreateIndex(studentInfoCollection, { admissionNumber: 1 }, { sparse: true }),
    safeCreateIndex(schoolHandbookCollection, { schoolId: 1, handbookId: 1 }, { unique: true }),
    safeCreateIndex(eventCelebrationCollection, { schoolId: 1, eventDate: 1 }),
    safeCreateIndex(schoolResourcesCollection, { schoolId: 1, date: -1, createdAt: -1 }),
    safeCreateIndex(classResourcesCollection, { groupId: 1, createdAt: -1 }),
    safeCreateIndex(lessonPlansCollection, { groupId: 1, date: -1, updatedAt: -1 }),
    safeCreateIndex(newsLetterCollection, { schoolId: 1, createdAt: -1 }),
    safeCreateIndex(announcementCollection, { createdAt: -1 }),
    safeCreateIndex(demographyCollection, { groupId: 1 }, { unique: false }),
    safeCreateIndex(libraryCollection, { bookId: 1 }, { unique: false }),
    safeCreateIndex(socialUrlCollection, { platform: 1 }, { unique: true }),
    safeCreateIndex(classPhotosCollection, { groupId: 1, uploadedAt: -1 }),
    safeCreateIndex(classNewsCollection, { groupId: 1, publishedAt: -1 }),
    safeCreateIndex(schoolNewsCollection, { isPublished: 1, date: -1, createdAt: -1 }),
    safeCreateIndex(
      schoolNewsCollection,
      { date: -1, isPublished: -1, createdAt: -1, _id: -1 },
      { name: 'schoolnews_feed_sort' },
    ),
    safeCreateIndex(
      schoolNewsCollection,
      { isPublished: 1, date: -1, createdAt: -1, _id: -1 },
      { name: 'schoolnews_published_feed_sort' },
    ),
    safeCreateIndex(staffLeaveCollection, { staffId: 1, createdAt: -1 }),
    safeCreateIndex(staffRequestCollection, { username: 1, createdAt: -1 }),
    safeCreateIndex(staffLeaveEntitlementsCollection, { staffId: 1, year: 1, leaveType: 1 }),
    safeCreateIndex(busGpsCollection, { busRouteCode: 1 }),
    safeCreateIndex(oneOnOneMeetingsCollection, { staffId: 1, startDateTime: -1 }),
    safeCreateIndex(gateRegisterCollection, { personType: 1, entryDate: -1 }),
    safeCreateIndex(employeeAttendanceCollection, { employeeId: 1, attendanceDate: 1 }, { unique: true }),
    safeCreateIndex(employeeAttendanceCollection, { attendanceDate: 1, status: 1 }),
    safeCreateIndex(studentAttendanceCollection, { studentId: 1, attendanceDate: 1 }, { unique: true, name: 'student_attendance_student_date' }),
    safeCreateIndex(studentAttendanceCollection, { studentId: 1, createdAt: -1 }),
    safeCreateIndex(staffResourcesCollection, { staffId: 1, createdAt: -1 }),
    safeCreateIndex(staffAccessCollection, { staffId: 1 }, { unique: true }),
  ]);
}

async function ensureStudentAttendanceUniqueness() {
  const duplicateGroups = await studentAttendanceCollection.aggregate([
    { $group: { _id: { studentId: '$studentId', attendanceDate: '$attendanceDate' }, ids: { $push: '$_id' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ]).toArray();
  for (const group of duplicateGroups) {
    const [, ...duplicates] = group.ids;
    if (duplicates.length > 0) await studentAttendanceCollection.deleteMany({ _id: { $in: duplicates } });
  }
  const indexes = await studentAttendanceCollection.listIndexes().toArray();
  for (const index of indexes) {
    if (index.name !== '_id_' && JSON.stringify(index.key) === JSON.stringify({ studentId: 1, attendanceDate: 1 }) && index.unique !== true) {
      await studentAttendanceCollection.dropIndex(index.name);
    }
  }
}

const connectMongo = createMongoConnector({
  getUri: () => mongoUri,
  initialize: initializeMongo,
  onFailure: (error) => {
    client = null;
    mongoInitialized = false;
    console.warn(
      'MongoDB connection diagnostics:',
      JSON.stringify(getMongoConnectionDiagnostics(error, {
        uri: mongoUri,
        database: mongoDatabase,
      })),
    );
  },
});

async function initializeMongo() {
  if (!client) {
    client = new MongoClient(mongoUri, {
      monitorCommands: true,
      connectTimeoutMS: 10000,
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 30000,
      waitQueueTimeoutMS: 5000,
    });
    performanceInstrumentation.attachMongoClient(client);
    await client.connect();
    const db = client.db(mongoDatabase);
    mainPageInfoCollection = db.collection('mainPageInfo');
    usersCollection = db.collection('users');
    studentCredentialsCollection = db.collection('student-creds');
    staffCredentialsCollection = db.collection('staff-creds');
    adminCredentialsCollection = db.collection('admin-creds');
    employeeInfoCollection = db.collection('employee-info');
    legacyStaffInfoCollection = db.collection('staff-info');
    groupsCollection = db.collection('groups');
    classesCollection = db.collection('classes');
    eventsCollection = db.collection('future-events-calender');
    legacyEventsCollection = db.collection('events');
    todayInClassCollection = db.collection('todayInClass');
    homeworkCollection = db.collection('home-work');
    staffUploadHomeworkCollection = db.collection('staff-uploadhw');
    onlineAssignmentCollection = db.collection('online-assignment');
    diaryCollection = db.collection('staff-diary');
    studentDiaryCollection = db.collection('student-diary');
    groupMessagesCollection = db.collection('groupMessages');
    studentMessagesCollection = db.collection('student-message');
    studentRequestsCollection = db.collection('student-request');
    studentCampaignCollection = db.collection('student-campaign');
    studentPtmCollection = db.collection('student-ptm');
    groupMessageCommentsCollection = db.collection('groupMessageComments');
    classTimetableCollection = db.collection('staff-timetable');
    legacyClassTimetableCollection = db.collection('class-timetable');
    studentInfoCollection = db.collection('stud-in');
    schoolHandbookCollection = db.collection('school-handbook');
    eventCelebrationCollection = db.collection('event-celebration');
    schoolResourcesCollection = db.collection('school-resources');
    classResourcesCollection = db.collection('class-resources');
    newsLetterCollection = db.collection('news-letter');
    announcementCollection = db.collection('announcement');
    demographyCollection = db.collection('demography');
    libraryCollection = db.collection('lib');
    socialUrlCollection = db.collection('social-url');
    classPhotosCollection = db.collection('photos-news');
    classNewsCollection = db.collection('photos-news');
    lessonPlansCollection = db.collection('class-planner');
    schoolNewsCollection = db.collection('schoolnews');
    medicalEventCollection = db.collection('medical-event');
    staffLeaveCollection = db.collection('emp-leave');
    staffRequestCollection = db.collection('staff-request');
    staffLeaveEntitlementsCollection = db.collection('staff-leave-entitlements');
    busGpsCollection = db.collection('bus gps');
    oneOnOneMeetingsCollection = db.collection('one-on-one-meetings');
    gateRegisterCollection = db.collection('gate-reg');
    employeeAttendanceCollection = db.collection('employee-attendance');
    studentAttendanceCollection = db.collection('student-attendance');
    staffResourcesCollection = db.collection('staff-resources');
    staffAccessCollection = db.collection('stf-access');
    imageBucket = new GridFSBucket(db, { bucketName: 'images' });
    console.log('MongoDB collections ready, including student-attendance');
    const migrationsEnabled = await runStartupDatabaseSetup(runStartupMigrations, {
      ensureIndexes: () => ensureIndexes(db),
      migrations: [
        copyLegacyCredentials,
        migrateLegacyStaffInfo,
        migrateLegacyEvents,
        migrateLegacyClassTimetable,
        migrateLegacyClasses,
      ],
    });
    if (migrationsEnabled) {
      console.warn('RUN_STARTUP_MIGRATIONS=true: startup migrations and index setup may modify database data.');
    } else {
      console.log('Startup migrations and index setup skipped; RUN_STARTUP_MIGRATIONS must be exactly "true" to enable them.');
    }
    if (isDemoAccountsEnabled(process.env)) {
      const demoResult = await ensureDemoAccounts({
        studentCredentialsCollection,
        staffCredentialsCollection,
        adminCredentialsCollection,
      });
      console.log(`Demo accounts check complete: created=${demoResult.created}, skipped=${demoResult.skipped}`);
    }
    mongoInitialized = true;
  }

  return mainPageInfoCollection;
}

async function copyLegacyCredentials() {
  const legacyCredentials = await usersCollection.find({}).toArray();
  const passwordFields = ['password', 'passwordHash', 'password_hash', 'hashedPassword'];
  let migrated = 0;
  let alreadyMigrated = 0;
  let failed = 0;

  for (const source of legacyCredentials) {
    if (!passwordFields.some((field) => source[field] !== undefined)) continue;
    const collection = credentialCollectionForRole(source.role);
    if (!collection) continue;

    const credential = { _id: source._id };
    for (const field of ['userId', 'email', 'role', 'createdAt', ...passwordFields]) {
      if (source[field] !== undefined) credential[field] = source[field];
    }

    const identityFilters = [{ _id: source._id }];
    if (source.userId) identityFilters.push({ userId: source.userId });
    if (source.email) identityFilters.push({ email: source.email });

    try {
      let destination = await collection.findOne({ $or: identityFilters });
      const destinationExisted = Boolean(destination);
      if (!destination) {
        if (source.password && !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(source.password)) {
          throw new Error('source password is not a bcrypt hash');
        }
        await collection.insertOne(credential);
        destination = await collection.findOne({ _id: source._id });
      }

      const destinationMatches = destination &&
        destination.userId === source.userId &&
        destination.email === source.email &&
        normalizeRole(destination.role) === normalizeRole(source.role) &&
        passwordFields.every((field) => destination[field] === source[field]);
      if (!destinationMatches) {
        throw new Error('destination credential does not match the users record');
      }

      const unset = Object.fromEntries(passwordFields.map((field) => [field, '']));
      const cleanup = await usersCollection.updateOne(
        { _id: source._id, ...Object.fromEntries(passwordFields.map((field) => [field, source[field]]).filter(([, value]) => value !== undefined)) },
        { $unset: unset },
      );
      if (cleanup.matchedCount !== 1) {
        throw new Error('users credential fields changed before cleanup');
      }

      const remaining = await usersCollection.findOne({ _id: source._id });
      const stillHasCredentials = passwordFields.some((field) => remaining?.[field] !== undefined);
      if (stillHasCredentials) throw new Error('credential fields remain in users after cleanup');

      if (destinationExisted) {
        alreadyMigrated += 1;
      } else {
        migrated += 1;
      }
    } catch (error) {
      failed += 1;
      console.error(`Credential migration failed for ${source.userId || source._id}:`, error.message);
    }
  }

  if (migrated || alreadyMigrated || failed) {
    console.log(`Credential migration complete: ${migrated} migrated, ${alreadyMigrated} already migrated, ${failed} failed.`);
  }
}

async function migrateLegacyClasses() {
  const legacyClasses = await groupsCollection.find({
    type: { $regex: '^class$', $options: 'i' },
  }).toArray();
  for (const legacyClass of legacyClasses) {
    const exists = await classesCollection.findOne({
      $or: [
        { id: legacyClass.id },
        { _id: legacyClass._id },
      ],
    });
    if (!exists) {
      await classesCollection.insertOne({
        ...legacyClass,
        migratedFrom: 'groups',
        migratedAt: new Date().toISOString(),
      });
    }
  }
}

async function migrateLegacyStaffInfo() {
  const employeeCount = await employeeInfoCollection.countDocuments();
  if (employeeCount > 0) return;

  const legacyStaff = await legacyStaffInfoCollection.find({}).toArray();
  if (legacyStaff.length > 0) await employeeInfoCollection.insertMany(legacyStaff);
}

async function migrateLegacyEvents() {
  const legacyEvents = await legacyEventsCollection.find({}).toArray();
  for (const event of legacyEvents) {
    const exists = await eventsCollection.findOne({ _id: event._id });
    if (!exists) await eventsCollection.insertOne(event);
  }
}

async function migrateLegacyClassTimetable() {
  const legacyEntries = await legacyClassTimetableCollection.find({}).toArray();
  for (const entry of legacyEntries) {
    const exists = await classTimetableCollection.findOne({ _id: entry._id });
    if (!exists) await classTimetableCollection.insertOne(entry);
  }
}

function sanitizeUserForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    userId: doc.userId || doc.userID || '',
    email: doc.email || doc.emailAddress || doc.userEmail || doc.adminEmail || doc.staffEmail || doc.studentEmail || '',
    role: normalizeRole(doc.role || 'student'),
  };
}

function sanitizeBusGpsForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    busRouteCode: doc.busRouteCode || '',
    busRouteStatus: doc.busRouteStatus || 'Active',
    year: doc.year || '',
    busRouteDescription: doc.busRouteDescription || '',
    busRouteDriver: doc.busRouteDriver || '',
    busNo: doc.busNo || '',
    hasGpsDevice: doc.hasGpsDevice || 'No',
    gpsStatus: doc.gpsStatus || 'Offline',
    engineStatus: doc.engineStatus || 'OFF',
    isActive: doc.isActive !== false,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeGateRegisterForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    gateNo: doc.gateNo || '',
    customGateNo: doc.customGateNo || '',
    personType: doc.personType || '',
    entryDate: doc.entryDate || null,
    status: doc.status || 'Registered',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeEmployeeAttendanceForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    employeeId: doc.employeeId || '',
    teacherId: doc.teacherId || doc.employeeId || '',
    employeeName: doc.employeeName || '',
    groupId: doc.groupId || '',
    groupName: doc.groupName || '',
    subjectId: doc.subjectId || '',
    subject: doc.subject || '',
    classType: doc.classType || '',
    attendanceDate: doc.attendanceDate || '',
    timeRecorded: doc.timeRecorded || null,
    attendanceType: doc.attendanceType || 'OnSite',
    distance: doc.distance ?? null,
    status: doc.status || 'Pending Approval',
    approved: doc.approved === true,
    present: doc.present !== false,
    selfAttendance: doc.selfAttendance !== false,
    isLate: doc.isLate === true,
    approvedBy: doc.approvedBy || null,
    approvedAt: doc.approvedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeOneOnOneMeetingForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    staffId: doc.staffId || '',
    staffName: doc.staffName || '',
    startDateTime: doc.startDateTime || null,
    endDateTime: doc.endDateTime || null,
    meetingTime: doc.meetingTime || '',
    meetingInfo: doc.meetingInfo || '',
    meetingUrl: doc.meetingUrl || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}
function sanitizeStaffResourceForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    staffId: doc.staffId || '',
    staffName: doc.staffName || '',
    description: doc.description || '',
    link: doc.link || '',
    slipReportImageUrl: doc.slipReportImageUrl || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeStaffForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    name: doc.name || '',
    designation: doc.designation || '',
    employeeCategory: doc.employeeCategory || '',
    employeeId: doc.employeeId || '',
    teaches: doc.teaches || '',
    about: doc.about || '',
    hobbiesAndInterest: doc.hobbiesAndInterest || '',
    role: doc.role || '',
    imageUrl: doc.imageUrl || '',
    mobileNo: doc.mobileNo || '',
    shareableContactNo: doc.shareableContactNo || '',
    mailId: doc.mailId || '',
    address: doc.address || '',
    briefIntroduction: doc.briefIntroduction || '',
    sports: doc.sports || '',
    sportsTrainingDetails: doc.sportsTrainingDetails || '',
    sportsTeamClub: doc.sportsTeamClub || '',
    achievements: doc.achievements || '',
    extraCurricularActivities: doc.extraCurricularActivities || '',
    extraCurricularTeamClub: doc.extraCurricularTeamClub || '',
    professionalBodyAssociation: doc.professionalBodyAssociation || '',
    whatYouDo: doc.whatYouDo || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeStudentForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    name: doc.name || '',
    className: doc.className || '',
    section: doc.section || '',
    studentId: doc.studentId || '',
    admissionNumber: doc.admissionNumber || '',
    parentName: doc.parentName || '',
    mobileNumber: doc.mobileNumber || '',
    address: doc.address || '',
    about: doc.about || '',
    hobbies: doc.hobbies || '',
    specialNeeds: doc.specialNeeds || doc.special_needs || '',
    role: doc.role || '',
    imageUrl: doc.imageUrl || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const STUDENT_LIST_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  name: 1,
  className: 1,
  section: 1,
  studentId: 1,
  admissionNumber: 1,
  admissionNo: 1,
  parentName: 1,
  mobileNumber: 1,
  address: 1,
  about: 1,
  hobbies: 1,
  specialNeeds: 1,
  special_needs: 1,
  role: 1,
  imageUrl: 1,
  createdAt: 1,
  updatedAt: 1,
});

function sanitizeStaffLeaveForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    staffId: doc.staffId || '',
    staffName: doc.staffName || '',
    leaveType: doc.leaveType || '',
    applicableYear: doc.applicableYear || null,
    startDate: doc.startDate || null,
    endDate: doc.endDate || null,
    beginHalfDay: doc.beginHalfDay === true,
    endHalfDay: doc.endHalfDay === true,
    effectiveDays: Number(doc.effectiveDays || 0),
    reason: doc.reason || '',
    status: doc.status || 'Pending',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeStaffLeaveEntitlementForResponse(doc) {
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    staffId: doc.staffId || '',
    leaveType: doc.leaveType || '',
    year: Number(doc.year || 0),
    totalLeaves: Number(doc.totalLeaves || 0),
    adjustment: Number(doc.adjustment || 0),
    leaveTaken: Number(doc.leaveTaken || 0),
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeMedicalEventForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    studentId: doc.studentId || '',
    studentName: doc.studentName || '',
    className: doc.className || '',
    description: doc.description || '',
    firstObservations: {
      symptomReported: doc.firstObservations?.symptomReported || '',
      specialNeedsKnown: doc.firstObservations?.specialNeedsKnown || '',
    },
    reportImage: doc.reportImage || '',
    reportedBy: doc.reportedBy || { userId: '', name: '' },
    lastModifiedBy: doc.lastModifiedBy || { userId: '', name: '' },
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
    lastModifiedAt: doc.lastModifiedAt || null,
  };
}

function sanitizeHandbookForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    schoolId: doc.schoolId || 'default-school',
    handbookId: doc.handbookId || 'staff-handbook',
    title: doc.title || 'Staff Handbook',
    shortDescription: doc.shortDescription || '',
    category: doc.category || 'Staff Handbook',
    displayOrder: doc.displayOrder || 1,
    overview: doc.overview || '',
    sections: Array.isArray(doc.sections) ? doc.sections : [],
    contacts: Array.isArray(doc.contacts) ? doc.contacts : [],
    documentUrl: doc.documentUrl || '',
    documentName: doc.documentName || '',
    isActive: doc.isActive !== false,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatStudentIdSequence(value) {
  const numeric = Number.parseInt(String(value), 10);
  if (!Number.isFinite(numeric) || numeric < 1) return 'STU0001';
  return `STU${String(numeric).padStart(4, '0')}`;
}

async function generateNextStudentId() {
  if (!studentInfoCollection) return 'STU0001';

  const docs = await studentInfoCollection
    .find({ studentId: { $regex: /^STU\d+$/i } }, { projection: { studentId: 1, _id: 0 } })
    .toArray();

  let max = 0;
  for (const document of docs) {
    const match = String(document.studentId || '').match(/^STU(\d+)$/i);
    if (!match) continue;
    const numeric = Number.parseInt(match[1], 10);
    if (Number.isFinite(numeric) && numeric > max) max = numeric;
  }

  return formatStudentIdSequence(max + 1);
}

function sanitizeGroupForResponse(doc, visibleStudentIds = null) {
  if (!doc) return null;
  const students = Array.isArray(doc.students) ? doc.students : [];
  const visibleStudents = visibleStudentIds
    ? students.filter((student) => [
        student?.id,
        student?._id,
        student?.studentId,
        student?.admissionNo,
        student?.admissionNumber,
        typeof student === 'string' ? student : '',
      ].some((value) => value != null && visibleStudentIds.has(String(value).trim())))
    : students;
  return {
    _id: doc._id ? doc._id.toString() : null,
    databaseId: doc._id ? doc._id.toString() : null,
    id: doc.id || '',
    name: doc.name || '',
    code: doc.code || doc.description || '',
    description: doc.description || doc.code || '',
    type: doc.type || 'Other',
    schoolId: doc.schoolId || 'default-school',
    status: doc.status || 'Active',
    year: doc.year || '',
    order: Number.isFinite(doc.order) ? Number(doc.order) : 0,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
    students: visibleStudents,
    studentCount: students.length,
    teachers: Array.isArray(doc.teachers) ? doc.teachers : [],
  };
}

function sanitizeEventForResponse(doc) {
  if (!doc) return null;
  return {
    _id: doc._id ? doc._id.toString() : null,
    id: doc.id || (doc._id ? doc._id.toString() : ''),
    groupId: doc.groupId || '',
    title: doc.title || '',
    startDate: doc.startDate || '',
    endDate: doc.endDate || null,
    startTime: doc.startTime || null,
    endTime: doc.endTime || null,
    description: doc.description || '',
    createdBy: doc.createdBy || '',
    color: doc.color || '#FF9800',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeEventCelebrationForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    _id: id,
    schoolId: doc.schoolId || 'default-school',
    heading: doc.heading || '',
    imageUrl: doc.imageUrl || '',
    subHeading: doc.subHeading || '',
    content: doc.content || '',
    eventDate: doc.eventDate || null,
    category: doc.category || 'Event',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeSchoolResourceForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    _id: id,
    schoolId: doc.schoolId || 'default-school',
    heading: doc.heading || '',
    date: doc.date || '',
    resourceName: doc.resourceName || '',
    imageUrl: doc.imageUrl || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const SCHOOL_RESOURCE_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  schoolId: 1,
  heading: 1,
  date: 1,
  resourceName: 1,
  imageUrl: 1,
  createdAt: 1,
  updatedAt: 1,
});

function sanitizeClassResourceForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    groupId: doc.groupId || '',
    heading: doc.title || doc.heading || '',
    date: doc.createdAt || doc.date || '',
    resourceName: doc.description || doc.resourceName || '',
    imageUrl: doc.fileUrl || doc.imageUrl || '',
    resourceType: doc.resourceType || '',
    fileName: doc.fileName || '',
    fileSize: Number.isFinite(doc.fileSize) ? doc.fileSize : null,
    mimeType: doc.mimeType || '',
    createdBy: doc.createdBy || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const CLASS_RESOURCE_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  groupId: 1,
  title: 1,
  heading: 1,
  createdAt: 1,
  date: 1,
  description: 1,
  resourceName: 1,
  fileUrl: 1,
  imageUrl: 1,
  resourceType: 1,
  fileName: 1,
  fileSize: 1,
  mimeType: 1,
  createdBy: 1,
  updatedAt: 1,
});

function sanitizeNewsLetterForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    _id: id,
    schoolId: doc.schoolId || 'default-school',
    heading: doc.heading || '',
    imageUrl: doc.imageUrl || '',
    introduction: doc.introduction || '',
    sections: Array.isArray(doc.sections) ? doc.sections.map((section) => ({
      subHeading: section && section.subHeading ? String(section.subHeading) : '',
      content: section && section.content ? String(section.content) : '',
    })) : [],
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const SCHOOL_NEWS_RESPONSE_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  title: 1,
  date: 1,
  news: 1,
  isPublished: 1,
  createdAt: 1,
  updatedAt: 1,
});

const SCHOOL_NEWS_SORT = Object.freeze({
  date: -1,
  isPublished: -1,
  createdAt: -1,
  _id: -1,
});

function sanitizeSchoolNewsForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    _id: id,
    title: doc.title || '',
    date: doc.date instanceof Date ? doc.date.toISOString() : (doc.date ? String(doc.date) : null),
    news: doc.news || '',
    isPublished: Boolean(doc.isPublished),
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeAnnouncementForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    _id: id,
    subject: doc.subject || '',
    from: doc.from || doc.fromName || '',
    to: Array.isArray(doc.to) ? doc.to.map((value) => String(value)) : [],
    createdOn: doc.createdOn || '',
    content: doc.content || '',
    likes: Array.isArray(doc.likes) ? doc.likes.map((value) => String(value)) : [],
    comments: Array.isArray(doc.comments) ? doc.comments.map((comment) => ({
      id: comment && comment.id ? String(comment.id) : null,
      name: comment && comment.name ? String(comment.name) : 'Student',
      text: comment && comment.text ? String(comment.text) : '',
      createdAt: comment && comment.createdAt ? String(comment.createdAt) : null,
    })) : [],
    reminders: Array.isArray(doc.reminders) ? doc.reminders.map((value) => String(value)) : [],
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeDemographyForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    _id: id,
    groupId: doc.groupId || '',
    groupName: doc.groupName || '',
    teachers: Array.isArray(doc.teachers) ? doc.teachers.map((member) => ({
      name: member && member.name ? String(member.name) : '',
      staffId: member && member.staffId ? String(member.staffId) : '',
    })) : [],
    otherTeachers: Array.isArray(doc.otherTeachers) ? doc.otherTeachers.map((member) => ({
      name: member && member.name ? String(member.name) : '',
      staffId: member && member.staffId ? String(member.staffId) : '',
    })) : [],
    students: Array.isArray(doc.students) ? doc.students.map((member) => ({
      name: member && member.name ? String(member.name) : '',
      studentId: member && member.studentId ? String(member.studentId) : '',
    })) : [],
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeLibraryBookForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    _id: id,
    bookName: doc.bookName || '',
    author: doc.author || '',
    bookId: doc.bookId || '',
    publisher: doc.publisher || '',
    availability: doc.availability === 'reserved' ? 'reserved' : 'available',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeSocialUrlForResponse(doc) {
  if (!doc) return null;
  return { platform: 'facebook', url: doc.url || '' };
}

function sanitizeWhatsAppForResponse(doc) {
  if (!doc) return null;
  return { platform: 'whatsapp', phoneNumber: doc.phoneNumber || '', text: doc.text || '' };
}

function sanitizeTodayInClassForResponse(doc) {
  if (!doc) return null;
  return {
    _id: doc._id ? doc._id.toString() : null,
    id: doc.id || (doc._id ? doc._id.toString() : ''),
    groupId: doc.groupId || '',
    date: doc.date || '',
    subject: doc.subject || '',
    message: doc.message || '',
    sendToStudents: doc.sendToStudents === true,
    sendToTeachers: doc.sendToTeachers === true,
    commentsAllowed: doc.commentsAllowed !== false,
    isHomework: doc.isHomework === true,
    attachments: Array.isArray(doc.attachments) ? doc.attachments : [],
    title: doc.title || '',
    dueDate: doc.dueDate || null,
    priority: doc.priority || 'Medium',
    topic: doc.topic || '',
    status: doc.status || '',
    teacherNotes: doc.teacherNotes || '',
    startTime: doc.startTime || '',
    endTime: doc.endTime || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function sanitizeOnlineAssignmentForResponse(doc) {
  if (!doc) return null;
  const attachmentValues = Array.isArray(doc.attachments)
    ? doc.attachments
    : (doc.attachment ? [doc.attachment] : []);
  return {
    _id: doc._id ? doc._id.toString() : null,
    id: doc.id || (doc._id ? doc._id.toString() : ''),
    groupId: doc.groupId || '',
    title: doc.title || '',
    subject: doc.subject || '',
    description: doc.description || '',
    instructions: doc.instructions || '',
    assignedDate: doc.assignedDate || null,
    dueDate: doc.dueDate || null,
    maxMarks: Number.isFinite(Number(doc.maxMarks)) ? Number(doc.maxMarks) : 0,
    status: doc.status || 'Active',
    folder: doc.folder || 'Assignments',
    attachment: doc.attachment || (attachmentValues[0] || ''),
    attachments: attachmentValues,
    submissions: Array.isArray(doc.submissions) ? doc.submissions : [],
    createdBy: doc.createdBy || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

async function canAccessOnlineAssignment(auth, assignment) {
  const role = normalizeRole(auth?.role);
  if (role === 'admin') return true;
  if (!['staff', 'student'].includes(role)) return false;
  const groupId = String(assignment?.groupId || '').trim();
  if (!groupId) return false;
  const group = await findGroupByReference(groupId);
  if (!group) return false;
  return role === 'staff'
    ? staffHasGroupAccess(auth, groupId, group)
    : studentHasGroupAccess(auth, group);
}

function onlineAssignmentForUser(assignment, auth) {
  const response = sanitizeOnlineAssignmentForResponse(assignment);
  if (normalizeRole(auth?.role) !== 'admin') response.submissions = [];
  return response;
}

function sanitizeGroupMessageForResponse(doc) {
  if (!doc) return null;
  return {
    _id: doc._id ? doc._id.toString() : null,
    id: doc.id || (doc._id ? doc._id.toString() : ''),
    groupId: doc.groupId || '',
    groupName: doc.groupName || '',
    title: doc.title || '',
    content: doc.content || doc.message || '',
    message: doc.content || doc.message || '',
    authorId: doc.authorId || '',
    authorRole: doc.authorRole || '',
    senderName: doc.senderName || '',
    senderEmail: doc.senderEmail || '',
    category: doc.category || '',
    messageType: doc.messageType || doc.category || '',
    priority: doc.priority || 'Normal',
    audience: Array.isArray(doc.audience) ? doc.audience : [],
    target: doc.target || '',
    approved: doc.approved === true,
    approvedById: doc.approvedById || '',
    imageUrl: doc.imageUrl || null,
    expiryDate: doc.expiryDate || null,
    createdBy: doc.createdBy || doc.authorId || '',
    commentsAllowed: doc.commentsAllowed !== false,
    likedBy: Array.isArray(doc.likedBy) ? doc.likedBy : [],
    comments: Array.isArray(doc.comments) ? doc.comments.map((comment) => ({
      id: comment.id || comment._id || null,
      studentId: comment.studentId || comment.userId || '',
      studentName: comment.studentName || comment.name || 'Student',
      text: comment.text || comment.comment || '',
      createdAt: comment.createdAt || new Date().toISOString(),
    })) : [],
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const GROUP_MESSAGE_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  groupId: 1,
  groupName: 1,
  title: 1,
  content: 1,
  message: 1,
  authorId: 1,
  authorRole: 1,
  senderName: 1,
  senderEmail: 1,
  category: 1,
  messageType: 1,
  priority: 1,
  audience: 1,
  target: 1,
  approved: 1,
  approvedById: 1,
  imageUrl: 1,
  expiryDate: 1,
  createdBy: 1,
  commentsAllowed: 1,
  likedBy: 1,
  comments: 1,
  createdAt: 1,
  updatedAt: 1,
});

const GROUP_MESSAGE_COMMENT_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  messageId: 1,
  groupId: 1,
  studentId: 1,
  userId: 1,
  studentName: 1,
  name: 1,
  comment: 1,
  text: 1,
  createdAt: 1,
  updatedAt: 1,
});

function sanitizeAdminMessageForResponse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : doc.id || '';
  return {
    id,
    subject: doc.subject || doc.title || '',
    message: doc.message || doc.content || '',
    messageType: doc.messageType || doc.category || 'General',
    senderId: doc.senderId || '',
    senderName: doc.senderName || 'Admin',
    senderRole: 'admin',
    sendToStudents: doc.sendToStudents === true,
    sendToStaff: doc.sendToStaff === true,
    groupId: doc.groupId || null,
    groupName: doc.groupName || 'All Groups',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const ADMIN_MESSAGE_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  subject: 1,
  title: 1,
  message: 1,
  content: 1,
  messageType: 1,
  category: 1,
  senderId: 1,
  senderName: 1,
  sendToStudents: 1,
  sendToStaff: 1,
  groupId: 1,
  groupName: 1,
  createdAt: 1,
  updatedAt: 1,
});

function groupIdVariants(groupId) {
  const variants = [groupId];
  const doubleSeparatorId = groupId.replace(/^SAMUNI-2022-/i, 'SAMUNI-2022--');
  if (!variants.includes(doubleSeparatorId)) {
    variants.push(doubleSeparatorId);
  }
  const singleSeparatorId = groupId.replace(/^SAMUNI-2022--/i, 'SAMUNI-2022-');
  if (!variants.includes(singleSeparatorId)) {
    variants.push(singleSeparatorId);
  }
  if (groupId.startsWith('SAMUNI-2022-')) {
    variants.push(groupId.substring('SAMUNI-2022-'.length));
    if (singleSeparatorId !== groupId) {
      variants.push(singleSeparatorId.substring('SAMUNI-2022-'.length));
    }
  }
  return [...new Set(variants)];
}

function recordIdSelector(recordId) {
  try {
    return { $or: [{ _id: new ObjectId(recordId) }, { id: recordId }] };
  } catch (_) {
    return { id: recordId };
  }
}

function groupReferenceSlug(value) {
  return value.toString().toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function findGroupByReference(groupId, options) {
  const variants = groupIdVariants(groupId);
  const exact = options
    ? await groupsCollection.findOne({ id: { $in: variants } }, options)
    : await groupsCollection.findOne({ id: { $in: variants } });
  if (exact) return exact;

  const requestedSlug = groupReferenceSlug(groupId.replace(/^SAMUNI-2022-/i, ''));
  const groups = options
    ? await groupsCollection.find({}, options).toArray()
    : await groupsCollection.find({}).toArray();
  return groups.find((group) => [group.id, group.name]
    .some((value) => groupReferenceSlug(value) === requestedSlug)) || null;
}

async function renumberGroups() {
  if (!groupsCollection) return;
  const groups = await groupsCollection.find({}).sort({ order: 1, createdAt: 1, _id: 1 }).toArray();
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    await groupsCollection.updateOne(
      { _id: group._id },
      { $set: { order: index + 1, updatedAt: new Date().toISOString() } }
    );
  }
}

// Employee Attendance CRUD
function employeeAttendancePayload(body) {
  const employeeId = String(body.employeeId || '').trim();
  const attendanceDate = String(body.attendanceDate || '').trim();
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!employeeId || !attendanceDate) return { error: 'Employee ID and attendance date are required.' };
  if (!datePattern.test(attendanceDate) || Number.isNaN(new Date(`${attendanceDate}T00:00:00Z`).getTime())) return { error: 'Attendance date must use YYYY-MM-DD format.' };
  const timeRecorded = body.timeRecorded ? new Date(body.timeRecorded) : new Date();
  if (Number.isNaN(timeRecorded.getTime())) return { error: 'Recorded time is invalid.' };
  const attendanceType = String(body.attendanceType || 'OnSite').trim();
  const groupId = String(body.groupId || '').trim();
  const groupName = String(body.groupName || '').trim();
  const subjectId = String(body.subjectId || '').trim();
  const subject = String(body.subject || '').trim();
  const classType = String(body.classType || '').trim();
  const distance = body.distance == null || body.distance === '' ? null : Number(body.distance);
  if (distance !== null && !Number.isFinite(distance)) return { error: 'Distance must be a valid number.' };
  return {
    values: {
      employeeId,
      attendanceDate,
      timeRecorded,
      attendanceType,
      groupId,
      groupName,
      subjectId,
      subject,
      classType,
      distance,
      present: body.present !== false,
      selfAttendance: body.selfAttendance !== false,
      isLate: body.isLate === true,
    },
  };
}

function employeeAttendanceObjectId(id) {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

async function findEmployeeForAttendance(employeeId, groupId = '') {
  const candidateIds = employeeId ? [employeeId] : [];
  if (groupId) {
    const group = await findGroupByReference(groupId);
    for (const teacher of Array.isArray(group?.teachers) ? group.teachers : []) {
      const teacherId = String(teacher?.teacherId || teacher?.employeeId || '').trim();
      if (teacherId && !candidateIds.includes(teacherId)) candidateIds.push(teacherId);
    }
  }
  if (candidateIds.length === 0) return null;
  return employeeInfoCollection.findOne({ employeeId: { $in: candidateIds } });
}

async function employeeIdForAuthenticatedStaff(auth) {
  const staff = await employeeInfoCollection.findOne({
    $or: [
      { employeeId: String(auth?.userId || '').trim() },
      { staffId: String(auth?.userId || '').trim() },
    ],
  });
  return staff ? String(staff.employeeId || staff.staffId || '').trim() : '';
}

function requireOwnStaffIdOrAdmin(paramName) {
  return (req, res, next) => requireRecipientRole(['admin', 'staff'])(req, res, async (error) => {
    if (error) return next(error);
    if (req.auth.role === 'admin') return next();
    try {
      await connectMongo();
      const employeeId = await employeeIdForAuthenticatedStaff(req.auth);
      if (!employeeId) return res.status(403).json({ message: 'Staff profile not found.' });
      if (String(req.params[paramName] || '').trim() !== employeeId) {
        return res.status(403).json({ message: 'You may only access your own staff records.' });
      }
      return next();
    } catch (lookupError) {
      return next(lookupError);
    }
  });
}

function requireAttendanceAdministrator(req, res, next) {
  return requireAdmin(req, res, next);
}

app.get('/api/employee-attendance', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const filter = {};
    if (req.query.date) filter.attendanceDate = String(req.query.date).trim();
    if (req.auth.role === 'admin') {
      if (req.query.employeeId) filter.employeeId = String(req.query.employeeId).trim();
    } else {
      const employeeId = await employeeIdForAuthenticatedStaff(req.auth);
      if (!employeeId) return res.status(403).json({ message: 'Staff attendance profile not found.' });
      if (req.query.employeeId && String(req.query.employeeId).trim() !== employeeId) {
        return res.status(403).json({ message: 'You may only access your own attendance records.' });
      }
      filter.employeeId = employeeId;
    }
    const records = await employeeAttendanceCollection.find(filter).sort({ attendanceDate: -1, timeRecorded: -1, _id: -1 }).toArray();
    return res.json(records.map(sanitizeEmployeeAttendanceForResponse));
  } catch (error) {
    console.error('GET /api/employee-attendance failed:', error);
    return res.status(500).json({ message: 'Unable to load employee attendance.' });
  }
});

app.get('/api/employee-attendance/summary', requireAttendanceAdministrator, async (req, res) => {
  try {
    await connectMongo();
    const date = String(req.query.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(422).json({ message: 'A valid date in YYYY-MM-DD format is required.' });
    const [total, records] = await Promise.all([
      employeeInfoCollection.countDocuments(),
      employeeAttendanceCollection.find({ attendanceDate: date }).toArray(),
    ]);
    const present = records.filter((record) => record.present !== false && record.approved === true).length;
    const pending = records.filter((record) => record.status === 'Pending Approval' || record.approved !== true).length;
    return res.json({ date, total, present, absent: Math.max(total - present, 0), pending, recorded: records.length, late: records.filter((record) => record.isLate === true).length });
  } catch (error) {
    console.error('GET /api/employee-attendance/summary failed:', error);
    return res.status(500).json({ message: 'Unable to calculate attendance summary.' });
  }
});

app.get('/api/employee-attendance/pending', requireAttendanceAdministrator, async (req, res) => {
  try {
    await connectMongo();
    const filter = { status: 'Pending Approval' };
    if (req.query.date) filter.attendanceDate = String(req.query.date).trim();
    const records = await employeeAttendanceCollection.find(filter).sort({ timeRecorded: 1, _id: 1 }).toArray();
    return res.json({ data: records.map(sanitizeEmployeeAttendanceForResponse) });
  } catch (error) {
    console.error('GET /api/employee-attendance/pending failed:', error);
    return res.status(500).json({ message: 'Unable to load pending attendance.' });
  }
});

app.get('/api/employee-attendance/late', requireAttendanceAdministrator, async (req, res) => {
  try {
    await connectMongo();
    const filter = { isLate: true };
    if (req.query.date) filter.attendanceDate = String(req.query.date).trim();
    const records = await employeeAttendanceCollection.find(filter).sort({ timeRecorded: -1, _id: -1 }).toArray();
    return res.json({ data: records.map(sanitizeEmployeeAttendanceForResponse) });
  } catch (error) {
    console.error('GET /api/employee-attendance/late failed:', error);
    return res.status(500).json({ message: 'Unable to load late attendance.' });
  }
});

app.get('/api/employee-attendance/:id', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    const id = employeeAttendanceObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid attendance ID.' });
    await connectMongo();
    const record = await employeeAttendanceCollection.findOne({ _id: id });
    if (!record) return res.status(404).json({ message: 'Attendance record not found.' });
    if (req.auth.role !== 'admin' &&
        String(record.employeeId || '') !== await employeeIdForAuthenticatedStaff(req.auth)) {
      return res.status(403).json({ message: 'You may only access your own attendance records.' });
    }
    return res.json(sanitizeEmployeeAttendanceForResponse(record));
  } catch (error) {
    console.error('GET /api/employee-attendance/:id failed:', error);
    return res.status(500).json({ message: 'Unable to load the attendance record.' });
  }
});

app.post('/api/employee-attendance', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    const { values, error } = employeeAttendancePayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    if (req.auth.role !== 'admin') {
      const employeeId = await employeeIdForAuthenticatedStaff(req.auth);
      if (!employeeId) return res.status(403).json({ message: 'Staff attendance profile not found.' });
      values.employeeId = employeeId;
    }
    const employee = await findEmployeeForAttendance(values.employeeId, values.groupId);
    if (!employee) return res.status(422).json({ message: 'Employee ID does not exist.' });
    const now = new Date();
    const document = { ...values, employeeId: employee.employeeId, teacherId: employee.employeeId, employeeName: employee.name, status: 'Pending Approval', approved: false, approvedBy: null, approvedAt: null, createdAt: now, updatedAt: now };
    const result = await employeeAttendanceCollection.insertOne(document);
    return res.status(201).json(sanitizeEmployeeAttendanceForResponse(await employeeAttendanceCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: 'Attendance is already recorded for this employee and date.' });
    console.error('POST /api/employee-attendance failed:', error);
    return res.status(500).json({ message: 'Unable to create employee attendance.' });
  }
});

app.put('/api/employee-attendance/:id', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    const id = employeeAttendanceObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid attendance ID.' });
    const { values, error } = employeeAttendancePayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const existing = await employeeAttendanceCollection.findOne({ _id: id });
    if (!existing) return res.status(404).json({ message: 'Attendance record not found.' });
    if (req.auth.role !== 'admin') {
      const employeeId = await employeeIdForAuthenticatedStaff(req.auth);
      if (!employeeId) return res.status(403).json({ message: 'Staff attendance profile not found.' });
      if (String(existing.employeeId || '') !== employeeId ||
          values.employeeId !== employeeId) {
        return res.status(403).json({ message: 'You may only modify your own attendance records.' });
      }
    }
    const employee = await findEmployeeForAttendance(values.employeeId, values.groupId);
    if (!employee) return res.status(422).json({ message: 'Employee ID does not exist.' });
    const result = await employeeAttendanceCollection.updateOne({ _id: id }, { $set: { ...values, employeeId: employee.employeeId, teacherId: employee.employeeId, employeeName: employee.name, updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Attendance record not found.' });
    return res.json(sanitizeEmployeeAttendanceForResponse(await employeeAttendanceCollection.findOne({ _id: id })));
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: 'Attendance is already recorded for this employee and date.' });
    console.error('PUT /api/employee-attendance/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update employee attendance.' });
  }
});

app.patch('/api/employee-attendance/:id/approve', requireAttendanceAdministrator, async (req, res) => {
  try {
    const id = employeeAttendanceObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid attendance ID.' });
    await connectMongo();
    const result = await employeeAttendanceCollection.updateOne({ _id: id }, { $set: { approved: true, status: 'Approved', approvedBy: req.auth?.userId || 'admin', approvedAt: new Date(), updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Attendance record not found.' });
    return res.json(sanitizeEmployeeAttendanceForResponse(await employeeAttendanceCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PATCH /api/employee-attendance/:id/approve failed:', error);
    return res.status(500).json({ message: 'Unable to approve attendance.' });
  }
});

app.patch('/api/employee-attendance/:id/late', requireAttendanceAdministrator, async (req, res) => {
  try {
    const id = employeeAttendanceObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid attendance ID.' });
    await connectMongo();
    const isLate = req.body?.isLate === true;
    const result = await employeeAttendanceCollection.updateOne({ _id: id }, { $set: { isLate, updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Attendance record not found.' });
    return res.json(sanitizeEmployeeAttendanceForResponse(await employeeAttendanceCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PATCH /api/employee-attendance/:id/late failed:', error);
    return res.status(500).json({ message: 'Unable to update late attendance.' });
  }
});

function studentAttendancePayload(body) {
  const studentId = String(body.studentId || '').trim();
  const attendanceDate = String(body.attendanceDate || '').trim();
  const className = String(body.className || '').trim();
  const reason = String(body.reason || '').trim();
  const status = String(body.status || (body.present === true ? 'Present' : 'Absent')).trim();
  if (!studentId) return { error: 'Student ID is required.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)) return { error: 'A valid attendance date in YYYY-MM-DD format is required.' };
  if (!['Present', 'Absent', 'Leave', 'Pending'].includes(status)) return { error: 'Attendance status must be Present, Absent, Leave, or Pending.' };
  if (status === 'Pending' && !reason) return { error: 'A reason is required for a leave request.' };
  return {
    values: {
      studentId,
      attendanceDate,
      className,
      subject: String(body.subject || 'All Day').trim() || 'All Day',
      classType: String(body.classType || 'Classroom').trim() || 'Classroom',
      reason,
      status,
      present: status === 'Present',
      studentName: String(body.studentName || '').trim(),
      section: String(body.section || '').trim(),
      admissionNumber: String(body.admissionNumber || '').trim(),
    },
  };
}

const STUDENT_ATTENDANCE_PROJECTION = Object.freeze({
  _id: 1,
  id: 1,
  studentId: 1,
  studentName: 1,
  admissionNumber: 1,
  className: 1,
  section: 1,
  attendanceDate: 1,
  subject: 1,
  classType: 1,
  reason: 1,
  status: 1,
  present: 1,
  markedBy: 1,
  createdAt: 1,
  updatedAt: 1,
});

async function studentAttendanceIdentifiers(auth) {
  const userId = String(auth?.userId || '').trim();
  if (!userId) return [];
  const profile = await studentInfoCollection.findOne({
    $or: [{ studentId: userId }, { admissionNumber: userId }],
  }, { projection: { studentId: 1, admissionNumber: 1 } });
  return [...new Set([
    userId,
    profile?.studentId,
    profile?.admissionNumber,
  ].filter((value) => value != null && String(value).trim()).map((value) => String(value).trim()))];
}

app.get('/api/student-attendance', requireRecipientRole(['student', 'staff', 'teacher', 'admin']), async (req, res) => {
  console.log('GET /api/student-attendance request:', {
    url: req.originalUrl,
    role: req.auth?.role,
    userId: req.auth?.userId,
  });
  try {
    await connectMongo();
    const role = String(req.auth?.role || '').toLowerCase();
    const filter = {};
    if (role === 'student') {
      const identifiers = await studentAttendanceIdentifiers(req.auth);
      if (identifiers.length === 0) return res.status(422).json({ message: 'Student ID is required.' });
      filter.$or = [
        { studentId: { $in: identifiers } },
        { admissionNumber: { $in: identifiers } },
      ];
    } else if (role === 'staff' || role === 'teacher') {
      const assignedIds = await staffAssignedStudentIds(req.auth);
      if (assignedIds.size === 0) {
        return res.status(403).json({ message: 'No assigned student records are available.' });
      }
      if (req.query.studentId &&
          !assignedIds.has(String(req.query.studentId).trim())) {
        return res.status(403).json({ message: 'You may only access attendance for students in your assigned groups.' });
      }
      filter.$or = [
        { studentId: { $in: [...assignedIds] } },
        { admissionNumber: { $in: [...assignedIds] } },
      ];
    } else if (req.query.studentId) {
      filter.studentId = String(req.query.studentId).trim();
    }
    if (req.query.date) filter.attendanceDate = String(req.query.date).trim();
    if (req.query.fromDate || req.query.toDate) {
      filter.attendanceDate = {};
      if (req.query.fromDate) filter.attendanceDate.$gte = String(req.query.fromDate).trim();
      if (req.query.toDate) filter.attendanceDate.$lte = String(req.query.toDate).trim();
    }
    if (req.query.className) filter.className = String(req.query.className).trim();
    if (req.query.status) filter.status = String(req.query.status).trim();
    const records = await studentAttendanceCollection
      .find(filter, { projection: STUDENT_ATTENDANCE_PROJECTION })
      .sort({ attendanceDate: -1, createdAt: -1 })
      .toArray();
    const data = records.map((record) => ({ ...record, _id: record._id.toString() }));
    console.log('GET /api/student-attendance returned records:', data.length);
    return res.json({ success: true, data });
  } catch (error) {
    console.error('GET /api/student-attendance MongoDB/API error:', error);
    return res.status(500).json({ message: 'Unable to load student attendance.' });
  }
});

app.post('/api/student-attendance', requireRecipientRole(['staff', 'teacher', 'admin']), async (req, res) => {
  try {
    const { values, error } = studentAttendancePayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const role = String(req.auth?.role || '').toLowerCase();
    const studentLookupId = role === 'student'
      ? String(req.auth.userId || '').trim()
      : values.studentId;
    const student = await findMedicalEventStudent(studentLookupId);
    if (!student) return res.status(404).json({ message: 'Student record not found.' });
    if (role === 'staff' || role === 'teacher') {
      const assignedIds = await staffAssignedStudentIds(req.auth);
      if (!studentIsInAssignedGroups(student, assignedIds)) {
        return res.status(403).json({ message: 'You may only record attendance for students in your assigned groups.' });
      }
    }
    values.studentId = String(student.studentId || student.admissionNumber || '').trim();
    values.studentName = String(student.name || '').trim();
    values.section = String(student.section || '').trim();
    values.admissionNumber = String(student.admissionNumber || '').trim();
    values.className = [student.className, student.section].filter(Boolean).join('-');
    if (['staff', 'teacher', 'admin'].includes(role)) values.markedBy = String(req.auth.userId || '').trim();
    const now = new Date();
    const result = await studentAttendanceCollection.findOneAndUpdate(
      { studentId: values.studentId, attendanceDate: values.attendanceDate },
      { $set: { ...values, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    const record = result.value || result;
    return res.status(201).json({ ...record, _id: record._id.toString() });
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: 'Attendance already exists for this student and date.' });
    console.error('POST /api/student-attendance failed:', error);
    return res.status(500).json({ message: 'Unable to save student attendance.' });
  }
});

// Gate Register CRUD
function gateRegisterPayload(body) {
  const gateNo = String(body.gateNo || '').trim();
  const customGateNo = String(body.customGateNo || '').trim();
  const personType = String(body.personType || '').trim();
  const allowedGates = ['1', '2', '3', 'Other'];
  const allowedPeople = ['Student', 'Staff', 'Parent', 'Others'];
  if (!allowedGates.includes(gateNo)) return { error: 'Gate number must be 1, 2, 3, or Other.' };
  if (gateNo === 'Other' && !customGateNo) return { error: 'Custom gate number is required for Other.' };
  if (!allowedPeople.includes(personType)) return { error: 'Person type must be Student, Staff, Parent, or Others.' };
  const entryDate = body.entryDate ? new Date(body.entryDate) : new Date();
  if (Number.isNaN(entryDate.getTime())) return { error: 'Entry date is invalid.' };
  return { values: { gateNo, customGateNo: gateNo === 'Other' ? customGateNo : '', personType, entryDate } };
}

function gateRegisterObjectId(id) {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

app.get('/api/gate-register', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const filter = {};
    if (req.query.personType) filter.personType = String(req.query.personType).trim();
    const records = await gateRegisterCollection.find(filter).sort({ entryDate: -1, _id: -1 }).toArray();
    return res.json(records.map(sanitizeGateRegisterForResponse));
  } catch (error) {
    console.error('GET /api/gate-register failed:', error);
    return res.status(500).json({ message: 'Unable to load gate register records.' });
  }
});

app.get('/api/gate-register/:id', requireAdmin, async (req, res) => {
  try {
    const id = gateRegisterObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid gate register ID.' });
    await connectMongo();
    const record = await gateRegisterCollection.findOne({ _id: id });
    if (!record) return res.status(404).json({ message: 'Gate register record not found.' });
    return res.json(sanitizeGateRegisterForResponse(record));
  } catch (error) {
    console.error('GET /api/gate-register/:id failed:', error);
    return res.status(500).json({ message: 'Unable to load the gate register record.' });
  }
});

app.post('/api/gate-register', requireAdmin, async (req, res) => {
  try {
    const { values, error } = gateRegisterPayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const now = new Date();
    const result = await gateRegisterCollection.insertOne({ ...values, status: 'Registered', createdAt: now, updatedAt: now });
    return res.status(201).json(sanitizeGateRegisterForResponse(await gateRegisterCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST /api/gate-register failed:', error);
    return res.status(500).json({ message: 'Unable to create the gate register record.' });
  }
});

app.put('/api/gate-register/:id', requireAdmin, async (req, res) => {
  try {
    const id = gateRegisterObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid gate register ID.' });
    const { values, error } = gateRegisterPayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const result = await gateRegisterCollection.updateOne({ _id: id }, { $set: { ...values, updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Gate register record not found.' });
    return res.json(sanitizeGateRegisterForResponse(await gateRegisterCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PUT /api/gate-register/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update the gate register record.' });
  }
});

app.delete('/api/gate-register/:id', requireAdmin, async (req, res) => {
  try {
    const id = gateRegisterObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid gate register ID.' });
    await connectMongo();
    const result = await gateRegisterCollection.deleteOne({ _id: id });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Gate register record not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/gate-register/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete the gate register record.' });
  }
});

// Bus GPS CRUD
function busGpsPayload(body) {
  const values = {
    busRouteCode: String(body.busRouteCode || '').trim(),
    busRouteStatus: String(body.busRouteStatus || '').trim(),
    year: String(body.year || '').trim(),
    busRouteDescription: String(body.busRouteDescription || '').trim(),
    busRouteDriver: String(body.busRouteDriver || '').trim(),
    busNo: String(body.busNo || '').trim(),
    hasGpsDevice: String(body.hasGpsDevice || '').trim(),
  };
  const missing = Object.entries(values).filter(([, value]) => !value).map(([key]) => key);
  if (missing.length > 0) return { error: `Required fields missing: ${missing.join(', ')}.` };
  if (!['Active', 'Inactive'].includes(values.busRouteStatus)) return { error: 'Bus route status must be Active or Inactive.' };
  if (!['Yes', 'No'].includes(values.hasGpsDevice)) return { error: 'hasGpsDevice must be Yes or No.' };
  return { values };
}

function busGpsObjectId(id) {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

app.get('/api/bus-gps', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const routes = await busGpsCollection.find({}).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json(routes.map(sanitizeBusGpsForResponse));
  } catch (error) {
    console.error('GET /api/bus-gps failed:', error);
    return res.status(500).json({ message: 'Unable to load bus routes.' });
  }
});

app.get('/api/bus-gps/:id', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    const id = busGpsObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid bus route ID.' });
    await connectMongo();
    const route = await busGpsCollection.findOne({ _id: id });
    if (!route) return res.status(404).json({ message: 'Bus route not found.' });
    return res.json(sanitizeBusGpsForResponse(route));
  } catch (error) {
    console.error('GET /api/bus-gps/:id failed:', error);
    return res.status(500).json({ message: 'Unable to load the bus route.' });
  }
});

app.post('/api/bus-gps', requireAdmin, async (req, res) => {
  try {
    const { values, error } = busGpsPayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const now = new Date().toISOString();
    const payload = { ...values, gpsStatus: values.hasGpsDevice === 'Yes' ? 'Online' : 'Offline', engineStatus: 'OFF', isActive: values.busRouteStatus === 'Active', createdAt: now, updatedAt: now };
    const result = await busGpsCollection.insertOne(payload);
    return res.status(201).json(sanitizeBusGpsForResponse(await busGpsCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST /api/bus-gps failed:', error);
    return res.status(500).json({ message: 'Unable to create the bus route.' });
  }
});

app.put('/api/bus-gps/:id', requireAdmin, async (req, res) => {
  try {
    const id = busGpsObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid bus route ID.' });
    const { values, error } = busGpsPayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const result = await busGpsCollection.updateOne({ _id: id }, { $set: { ...values, isActive: values.busRouteStatus === 'Active', updatedAt: new Date().toISOString() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Bus route not found.' });
    return res.json(sanitizeBusGpsForResponse(await busGpsCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PUT /api/bus-gps/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update the bus route.' });
  }
});

app.delete('/api/bus-gps/:id', requireAdmin, async (req, res) => {
  try {
    const id = busGpsObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid bus route ID.' });
    await connectMongo();
    const result = await busGpsCollection.deleteOne({ _id: id });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Bus route not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/bus-gps/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete the bus route.' });
  }
});

app.patch('/api/bus-gps/:id/gps-status', requireAdmin, async (req, res) => {
  try {
    const id = busGpsObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid bus route ID.' });
    const gpsStatus = String(req.body?.gpsStatus || '').trim();
    if (!['Online', 'Offline'].includes(gpsStatus)) return res.status(422).json({ message: 'GPS status must be Online or Offline.' });
    await connectMongo();
    const result = await busGpsCollection.updateOne({ _id: id }, { $set: { gpsStatus, updatedAt: new Date().toISOString() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Bus route not found.' });
    return res.json(sanitizeBusGpsForResponse(await busGpsCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PATCH /api/bus-gps/:id/gps-status failed:', error);
    return res.status(500).json({ message: 'Unable to update GPS status.' });
  }
});

// Classes CRUD
app.get('/api/classes', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const schoolId = String(req.query.schoolId || 'default-school').trim() || 'default-school';
    const classes = await classesCollection.find({
      type: { $regex: '^class$', $options: 'i' },
      $or: [{ schoolId }, { schoolId: { $exists: false } }],
    }).sort({ order: 1, createdAt: 1, _id: 1 }).toArray();
    const auth = verifyAuthToken(readAuthToken(req));
    const role = (auth?.role || '').toLowerCase();
    let visibleClasses = classes;
    if (role === 'staff' || role === 'teacher') {
      const staff = await findStaffForAccess(auth.userId, {
        projection: STAFF_ACCESS_IDENTITY_PROJECTION,
      });
      const staffId = staff?.employeeId || staff?._id?.toString();
      const access = staffId
        ? await staffAccessCollection.findOne(
          { staffId },
          { projection: STAFF_GROUP_ACCESS_PROJECTION },
        )
        : null;
      const allowed = new Set(
        access && Array.isArray(access.classTeacherIds)
          ? access.classTeacherIds.map((value) => String(value))
          : [],
      );
      visibleClasses = classes.filter((item) =>
        allowed.has(String(item.id || item._id)),
      );
    }
    console.log(`GET /api/classes school=${schoolId} returned=${visibleClasses.length}`);
    return res.json(visibleClasses.map(sanitizeGroupForResponse));
  } catch (error) {
    console.error('GET /api/classes failed:', error);
    return res.status(500).json({ message: 'Unable to load classes.' });
  }
});

app.post('/api/classes', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const id = String(body.id || '').trim();
    const type = String(body.type || '').trim();
    const description = String(body.description || body.code || '').trim();
    const status = String(body.status || 'Active').trim();
    const year = String(body.year || '').trim();
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    if (type.toLowerCase() !== 'class') {
      return res.status(422).json({ message: 'Class type must be class.' });
    }
    if (!name || !id || !description || !year) {
      return res.status(422).json({ message: 'All fields are required.' });
    }
    const exists = await classesCollection.findOne({ id, schoolId });
    if (exists) return res.status(409).json({ message: 'Class ID already exists.' });
    const now = new Date().toISOString();
    const toSave = {
      name,
      id,
      type: 'class',
      description,
      code: description,
      status,
      year,
      schoolId,
      order: await classesCollection.countDocuments({ schoolId }) + 1,
      createdAt: now,
      updatedAt: now,
      students: [],
      teachers: [],
    };
    const result = await classesCollection.insertOne(toSave);
    return res.status(201).json(sanitizeGroupForResponse(
      await classesCollection.findOne({ _id: result.insertedId }),
    ));
  } catch (error) {
    console.error('POST /api/classes failed:', error);
    return res.status(500).json({ message: 'Unable to create class.' });
  }
});

app.put('/api/classes/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    const idParam = req.params.id;
    const selector = ObjectId.isValid(idParam)
      ? { _id: new ObjectId(idParam) }
      : { id: idParam, schoolId };
    const existing = await classesCollection.findOne(selector);
    if (!existing || String(existing.type || '').toLowerCase() !== 'class') {
      return res.status(404).json({ message: 'Class not found.' });
    }
    if ((existing.schoolId || 'default-school') !== schoolId) {
      return res.status(404).json({ message: 'Class not found.' });
    }
    const name = String(body.name || '').trim();
    const id = String(body.id || '').trim();
    const type = String(body.type || '').trim();
    const description = String(body.description || body.code || '').trim();
    const status = String(body.status || 'Active').trim();
    const year = String(body.year || '').trim();
    if (type.toLowerCase() !== 'class' || !name || !id || !description || !year) {
      return res.status(422).json({ message: 'All class fields are required.' });
    }
    const duplicate = await classesCollection.findOne({
      id,
      schoolId,
      _id: { $ne: existing._id },
    });
    if (duplicate) return res.status(409).json({ message: 'Class ID already exists.' });
    await classesCollection.updateOne({ _id: existing._id }, {
      $set: { name, id, type: 'class', description, code: description, status, year, updatedAt: new Date().toISOString() },
    });
    return res.json(sanitizeGroupForResponse(await classesCollection.findOne({ _id: existing._id })));
  } catch (error) {
    console.error('PUT /api/classes/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update class.' });
  }
});

app.delete('/api/classes/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const schoolId = String(req.query.schoolId || 'default-school').trim() || 'default-school';
    const idParam = req.params.id;
    const selector = ObjectId.isValid(idParam)
      ? { _id: new ObjectId(idParam), schoolId }
      : { id: idParam, schoolId };
    const result = await classesCollection.deleteOne({ ...selector, type: { $regex: '^class$', $options: 'i' } });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Class not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/classes/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete class.' });
  }
});

// Groups CRUD
app.get('/api/groups', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const type = String(req.query.type || '').trim().toLowerCase();
    const schoolId = String(req.query.schoolId || 'default-school').trim() || 'default-school';
    const filter = {};
    if (type === 'class') {
      filter.type = { $regex: '^class$', $options: 'i' };
      filter.$or = [{ schoolId }, { schoolId: { $exists: false } }];
    } else if (type) {
      filter.type = { $regex: `^${type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' };
    }
    let groups = await groupsCollection.find(filter).sort({ order: 1, createdAt: 1, _id: 1 }).toArray();
    const role = normalizeRole(req.auth.role);
    let visibleStudentIds = null;
    if (role === 'staff') {
      const staff = await findStaffForAccess(req.auth.userId, {
        projection: STAFF_ACCESS_IDENTITY_PROJECTION,
      });
      const staffId = staff?.employeeId || staff?._id?.toString();
      const access = staffId
        ? await staffAccessCollection.findOne(
          { staffId },
          { projection: STAFF_GROUP_ACCESS_PROJECTION },
        )
        : null;
      const allowed = new Set(
        access
          ? [
              ...(Array.isArray(access.groupIds) ? access.groupIds : []),
              ...(Array.isArray(access.classTeacherIds) ? access.classTeacherIds : []),
            ].map((value) => String(value))
          : [],
      );
      groups = groups.filter((group) =>
        allowed.has(String(group.id || group._id)),
      );
    } else if (role === 'student') {
      const student = await studentInfoCollection.findOne({
        $or: [
          { studentId: req.auth.userId },
          { admissionNumber: req.auth.userId },
        ],
      }, { projection: { _id: 1, studentId: 1, admissionNumber: 1 } });
      if (!student) return res.status(403).json({ message: 'Student profile not found.' });
      const identityValues = [
        req.auth.userId,
        student.studentId,
        student.admissionNumber,
        student._id?.toString(),
      ].filter(Boolean).map((value) => String(value));
      visibleStudentIds = new Set(identityValues);
      groups = groups.filter((group) =>
        (Array.isArray(group.students) ? group.students : []).some((entry) =>
          [entry?.id, entry?._id, entry?.studentId, entry?.admissionNumber]
            .some((value) => value != null && identityValues.includes(String(value)))
            || (typeof entry === 'string' && identityValues.includes(entry))),
      );
    }
    console.log(`GET /api/groups type=${type || 'all'} school=${schoolId} returned=${groups.length}`);
    return res.json(groups.map((group) => sanitizeGroupForResponse(group, visibleStudentIds)));
  } catch (error) {
    console.error('GET /api/groups failed:', error);
    return res.status(500).json({ message: 'Unable to load groups.' });
  }
});

app.get('/api/groups/:groupId', async (req, res) => {
  try {
    await connectMongo();
    const requestedId = (req.params.groupId || '').trim();
    let group = null;
    try {
      group = await groupsCollection.findOne({ _id: new ObjectId(requestedId) });
    } catch (_) {
      group = await groupsCollection.findOne({ id: requestedId });
    }
    if (!group) return res.status(404).json({ message: 'Group not found.' });
    let visibleStudentIds = null;
    if (req.auth.role === 'student') {
      const student = await studentInfoCollection.findOne({
        $or: [
          { studentId: req.auth.userId },
          { admissionNumber: req.auth.userId },
        ],
      }, { projection: { _id: 1, studentId: 1, admissionNumber: 1 } });
      visibleStudentIds = new Set([
        req.auth.userId,
        student?.studentId,
        student?.admissionNumber,
        student?._id?.toString(),
      ].filter(Boolean).map((value) => String(value)));
    }
    return res.json(sanitizeGroupForResponse(group, visibleStudentIds));
  } catch (error) {
    console.error('GET /api/groups/:groupId failed:', error);
    return res.status(500).json({ message: 'Unable to load group details.' });
  }
});

app.get('/api/groups/:groupId/events', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const events = await eventsCollection
      .find({ groupId: { $in: groupIdVariants(groupId) } })
      .sort({ startDate: 1, startTime: 1, createdAt: 1 })
      .toArray();
    return res.json(events.map(sanitizeEventForResponse));
  } catch (error) {
    console.error('GET /api/groups/:groupId/events failed:', error);
    return res.status(500).json({ message: 'Unable to load group events.' });
  }
});

app.post('/api/groups/:groupId/events', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const body = req.body || {};
    const title = (body.title || '').toString().trim();
    const startDate = (body.startDate || '').toString().trim();
    const endDate = (body.endDate || startDate).toString().trim();

    if (!groupId || !title || !startDate || Number.isNaN(Date.parse(startDate))) {
      return res.status(422).json({ message: 'groupId, title, and a valid startDate are required.' });
    }

    const group = await findGroupByReference(groupId);
    if (!group) return res.status(404).json({ message: 'Group not found.' });

    const now = new Date().toISOString();
    const event = {
      groupId,
      title,
      startDate,
      endDate: Number.isNaN(Date.parse(endDate)) ? startDate : endDate,
      startTime: body.startTime ? body.startTime.toString().trim() : null,
      endTime: body.endTime ? body.endTime.toString().trim() : null,
      description: body.description ? body.description.toString().trim() : '',
      createdBy: body.createdBy ? body.createdBy.toString().trim() : '',
      color: body.color ? body.color.toString().trim() : '#FF9800',
      createdAt: now,
      updatedAt: now,
    };

    const result = await eventsCollection.insertOne(event);
    const saved = await eventsCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeEventForResponse(saved));
  } catch (error) {
    console.error('POST /api/groups/:groupId/events failed:', error);
    return res.status(500).json({ message: 'Unable to create group event.' });
  }
});

app.put('/api/groups/:groupId/events/:eventId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const eventId = (req.params.eventId || '').trim();
    const body = req.body || {};
    const title = (body.title || '').toString().trim();
    const startDate = (body.startDate || '').toString().trim();
    if (!groupId || !eventId || !title || !startDate || Number.isNaN(Date.parse(startDate))) {
      return res.status(422).json({ message: 'groupId, title, and a valid startDate are required.' });
    }

    const selector = { groupId: { $in: groupIdVariants(groupId) } };
    try {
      selector._id = new ObjectId(eventId);
    } catch (_) {
      selector.id = eventId;
    }
    const now = new Date().toISOString();
    const update = {
      title,
      startDate,
      endDate: body.endDate ? body.endDate.toString().trim() : startDate,
      startTime: body.startTime ? body.startTime.toString().trim() : null,
      endTime: body.endTime ? body.endTime.toString().trim() : null,
      description: body.description ? body.description.toString().trim() : '',
      color: body.color ? body.color.toString().trim() : '#FF9800',
      updatedAt: now,
    };
    const result = await eventsCollection.updateOne(selector, { $set: update });
    if (!result.matchedCount) return res.status(404).json({ message: 'Event not found.' });
    const saved = await eventsCollection.findOne(selector);
    return res.json(sanitizeEventForResponse(saved));
  } catch (error) {
    console.error('PUT /api/groups/:groupId/events/:eventId failed:', error);
    return res.status(500).json({ message: 'Unable to update group event.' });
  }
});

app.delete('/api/groups/:groupId/events/:eventId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const eventId = (req.params.eventId || '').trim();
    const selector = { groupId: { $in: groupIdVariants(groupId) } };
    try {
      selector._id = new ObjectId(eventId);
    } catch (_) {
      selector.id = eventId;
    }
    const result = await eventsCollection.deleteOne(selector);
    if (!result.deletedCount) return res.status(404).json({ message: 'Event not found.' });
    return res.sendStatus(204);
  } catch (error) {
    console.error('DELETE /api/groups/:groupId/events/:eventId failed:', error);
    return res.status(500).json({ message: 'Unable to delete group event.' });
  }
});

app.get('/api/groups/:groupId/today-in-class', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const records = await todayInClassCollection
      .find({ groupId: { $in: groupIdVariants(groupId) } })
      .sort({ date: -1, createdAt: -1 })
      .toArray();
    return res.json(records.map(sanitizeTodayInClassForResponse));
  } catch (error) {
    console.error('GET /api/groups/:groupId/today-in-class failed:', error);
    return res.status(500).json({ message: 'Unable to load Today in Class.' });
  }
});

app.get('/api/groups/:groupId/homework', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const records = await homeworkCollection
      .find({ groupId: { $in: groupIdVariants(groupId) } })
      .sort({ date: -1, createdAt: -1 })
      .toArray();
    return res.json(records.map((record) => ({
      ...sanitizeTodayInClassForResponse(record),
      isHomework: true,
    })));
  } catch (error) {
    console.error('GET /api/groups/:groupId/homework failed:', error);
    return res.status(500).json({ message: 'Unable to load Homework.' });
  }
});

app.get('/api/online-assignment', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const allRecords = await onlineAssignmentCollection
      .find({})
      .sort({ dueDate: -1, createdAt: -1 })
      .toArray();
    const records = req.auth.role === 'admin'
      ? allRecords
      : (await Promise.all(allRecords.map(async (record) =>
        (await canAccessOnlineAssignment(req.auth, record)) ? record : null,
      ))).filter(Boolean);
    return res.json(records.map((record) => onlineAssignmentForUser(record, req.auth)));
  } catch (error) {
    console.error('GET /api/online-assignment failed:', error);
    return res.status(500).json({ message: 'Unable to load assignments.' });
  }
});

app.post('/api/online-assignment', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const auth = req.auth;
    const title = (body.title || '').toString().trim();
    const subject = (body.subject || '').toString().trim();
    const description = (body.description || '').toString().trim();
    const instructions = (body.instructions || '').toString().trim();
    const assignedDate = (body.assignedDate || '').toString().trim();
    const dueDate = (body.dueDate || '').toString().trim();
    const maxMarks = Number(body.maxMarks ?? 0);
    const status = (body.status || 'Active').toString().trim();
    const folder = (body.folder || 'Assignments').toString().trim();

    if (!title || !assignedDate || !dueDate || Number.isNaN(Date.parse(assignedDate)) || Number.isNaN(Date.parse(dueDate))) {
      return res.status(422).json({ message: 'Title, assigned date, and due date are required.' });
    }
    if (auth.role === 'staff') {
      if (!(await canAccessOnlineAssignment(auth, { groupId: body.groupId }))) {
        return res.status(403).json({ message: 'You may only create assignments for your assigned groups.' });
      }
      if (Array.isArray(body.submissions) && body.submissions.length > 0) {
        return res.status(403).json({ message: 'Only administrators may manage assignment submissions until they are linked to student IDs.' });
      }
    }

    const attachmentValues = Array.isArray(body.attachments)
      ? body.attachments.map((item) => String(item ?? '').trim()).filter(Boolean)
      : (body.attachment ? [String(body.attachment).trim()].filter(Boolean) : []);
    const now = new Date().toISOString();
    const record = {
      groupId: (body.groupId || '').toString().trim(),
      title,
      subject,
      description,
      instructions,
      assignedDate,
      dueDate,
      maxMarks: Number.isFinite(maxMarks) ? maxMarks : 0,
      status,
      folder,
      attachment: attachmentValues[0] || '',
      attachments: attachmentValues,
      submissions: auth.role === 'admin' && Array.isArray(body.submissions) ? body.submissions.map((item) => ({
        id: item?.id || new Date().getTime().toString(),
        studentName: item?.studentName || '',
        submittedDate: item?.submittedDate || now,
        status: item?.status || 'Pending',
        marks: item?.marks ?? null,
        feedback: item?.feedback || '',
      })) : [],
      createdBy: auth.userId,
      createdAt: now,
      updatedAt: now,
    };

    const result = await onlineAssignmentCollection.insertOne(record);
    const saved = await onlineAssignmentCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(onlineAssignmentForUser(saved, auth));
  } catch (error) {
    console.error('POST /api/online-assignment failed:', error);
    return res.status(500).json({ message: 'Unable to save assignment.' });
  }
});

app.get('/api/online-assignment/:assignmentId', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const assignmentId = (req.params.assignmentId || '').trim();
    if (!assignmentId) return res.status(422).json({ message: 'Assignment id is required.' });
    const doc = await onlineAssignmentCollection.findOne(recordIdSelector(assignmentId));
    if (!doc) return res.status(404).json({ message: 'Assignment not found.' });
    if (!(await canAccessOnlineAssignment(req.auth, doc))) {
      return res.status(403).json({ message: 'You do not have access to this assignment.' });
    }
    return res.json(onlineAssignmentForUser(doc, req.auth));
  } catch (error) {
    console.error('GET /api/online-assignment/:assignmentId failed:', error);
    return res.status(500).json({ message: 'Unable to load assignment.' });
  }
});

app.put('/api/online-assignment/:assignmentId', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const assignmentId = (req.params.assignmentId || '').trim();
    const body = req.body || {};
    const auth = req.auth;
    const title = (body.title || '').toString().trim();
    const subject = (body.subject || '').toString().trim();
    const description = (body.description || '').toString().trim();
    const instructions = (body.instructions || '').toString().trim();
    const assignedDate = (body.assignedDate || '').toString().trim();
    const dueDate = (body.dueDate || '').toString().trim();
    const maxMarks = Number(body.maxMarks ?? 0);
    const status = (body.status || 'Active').toString().trim();
    const folder = (body.folder || 'Assignments').toString().trim();

    if (!assignmentId || !title || !assignedDate || !dueDate || Number.isNaN(Date.parse(assignedDate)) || Number.isNaN(Date.parse(dueDate))) {
      return res.status(422).json({ message: 'Title, assigned date, and due date are required.' });
    }

    const attachmentValues = Array.isArray(body.attachments)
      ? body.attachments.map((item) => String(item ?? '').trim()).filter(Boolean)
      : (body.attachment ? [String(body.attachment).trim()].filter(Boolean) : []);
    const selector = recordIdSelector(assignmentId);
    const existing = await onlineAssignmentCollection.findOne(selector);
    if (!existing) return res.status(404).json({ message: 'Assignment not found.' });
    if (!(await canAccessOnlineAssignment(auth, existing))) {
      return res.status(403).json({ message: 'You do not have access to this assignment.' });
    }
    if (auth.role === 'staff' && Object.hasOwn(body, 'submissions')) {
      return res.status(403).json({ message: 'Only administrators may manage assignment submissions until they are linked to student IDs.' });
    }
    const update = {
      title,
      subject,
      description,
      instructions,
      assignedDate,
      dueDate,
      maxMarks: Number.isFinite(maxMarks) ? maxMarks : 0,
      status,
      folder,
      attachment: attachmentValues[0] || '',
      attachments: attachmentValues,
      ...(auth.role === 'admin' ? { submissions: Array.isArray(body.submissions) ? body.submissions.map((item) => ({
        id: item?.id || new Date().getTime().toString(),
        studentName: item?.studentName || '',
        submittedDate: item?.submittedDate || new Date().toISOString(),
        status: item?.status || 'Pending',
        marks: item?.marks ?? null,
        feedback: item?.feedback || '',
      })) : [] } : {}),
      createdBy: auth.userId,
      updatedAt: new Date().toISOString(),
    };

    const result = await onlineAssignmentCollection.updateOne(selector, { $set: update });
    if (!result.matchedCount) return res.status(404).json({ message: 'Assignment not found.' });
    const saved = await onlineAssignmentCollection.findOne(selector);
    return res.json(onlineAssignmentForUser(saved, auth));
  } catch (error) {
    console.error('PUT /api/online-assignment/:assignmentId failed:', error);
    return res.status(500).json({ message: 'Unable to update assignment.' });
  }
});

app.delete('/api/online-assignment/:assignmentId', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const selector = recordIdSelector(req.params.assignmentId);
    const existing = await onlineAssignmentCollection.findOne(selector);
    if (!existing) return res.status(404).json({ message: 'Assignment not found.' });
    if (!(await canAccessOnlineAssignment(req.auth, existing))) {
      return res.status(403).json({ message: 'You do not have access to this assignment.' });
    }
    const result = await onlineAssignmentCollection.deleteOne(selector);
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Assignment not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/online-assignment/:assignmentId failed:', error);
    return res.status(500).json({ message: 'Unable to delete assignment.' });
  }
});

function sanitizeClassTimetableForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    groupId: doc.groupId || '', day: doc.day || '', startTime: doc.startTime || '', endTime: doc.endTime || '',
    subject: doc.subject || '', teacher: doc.teacher || '', room: doc.room || '', notes: doc.notes || '',
    createdAt: doc.createdAt || '', updatedAt: doc.updatedAt || '',
  };
}

function sanitizeLessonPlanForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || null,
    groupId: doc.groupId || '',
    date: doc.date || '',
    subject: doc.subject || '',
    topic: doc.topic || '',
    startTime: doc.startTime || '',
    endTime: doc.endTime || '',
    teacher: doc.teacher || '',
    learningObjectives: doc.learningObjectives || '',
    notes: doc.notes || '',
    room: doc.room || '',
    status: doc.status || 'Planned',
    attachments: Array.isArray(doc.attachments) ? doc.attachments : [],
    completionNotes: doc.completionNotes || '',
    createdAt: doc.createdAt || '',
    updatedAt: doc.updatedAt || '',
  };
}

function timetableSelector(groupId, entryId) {
  return { groupId: { $in: groupIdVariants(groupId) }, ...recordIdSelector(entryId) };
}

app.get('/api/groups/:groupId/class-timetable', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const entries = await classTimetableCollection.find({ groupId: { $in: groupIdVariants(groupId) } }).toArray();
    return res.json(entries.map(sanitizeClassTimetableForResponse));
  } catch (error) {
    console.error('GET class timetable failed:', error);
    return res.status(500).json({ message: 'Unable to load class timetable.' });
  }
});

app.post('/api/groups/:groupId/class-timetable', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const body = req.body || {};
    const values = ['day', 'startTime', 'endTime', 'subject', 'teacher'];
    const entry = Object.fromEntries([...values, 'room', 'notes'].map((field) => [field, (body[field] || '').toString().trim()]));
    if (!groupId || values.some((field) => !entry[field])) return res.status(422).json({ message: 'Day, start time, end time, subject, and teacher are required.' });
    const now = new Date().toISOString();
    const result = await classTimetableCollection.insertOne({ groupId, ...entry, createdAt: now, updatedAt: now });
    return res.status(201).json(sanitizeClassTimetableForResponse(await classTimetableCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST class timetable failed:', error);
    return res.status(500).json({ message: 'Unable to save class timetable.' });
  }
});

app.put('/api/groups/:groupId/class-timetable/:entryId', async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const values = ['day', 'startTime', 'endTime', 'subject', 'teacher'];
    const update = Object.fromEntries([...values, 'room', 'notes'].map((field) => [field, (body[field] || '').toString().trim()]));
    if (values.some((field) => !update[field])) return res.status(422).json({ message: 'Day, start time, end time, subject, and teacher are required.' });
    update.updatedAt = new Date().toISOString();
    const selector = timetableSelector((req.params.groupId || '').trim(), req.params.entryId);
    const result = await classTimetableCollection.updateOne(selector, { $set: update });
    if (!result.matchedCount) return res.status(404).json({ message: 'Timetable entry not found.' });
    return res.json(sanitizeClassTimetableForResponse(await classTimetableCollection.findOne(selector)));
  } catch (error) {
    console.error('PUT class timetable failed:', error);
    return res.status(500).json({ message: 'Unable to update class timetable.' });
  }
});

app.delete('/api/groups/:groupId/class-timetable/:entryId', async (req, res) => {
  try {
    await connectMongo();
    const selector = timetableSelector((req.params.groupId || '').trim(), req.params.entryId);
    const result = await classTimetableCollection.deleteOne(selector);
    if (!result.deletedCount) return res.status(404).json({ message: 'Timetable entry not found.' });
    return res.sendStatus(204);
  } catch (error) {
    console.error('DELETE class timetable failed:', error);
    return res.status(500).json({ message: 'Unable to delete class timetable.' });
  }
});

// Lesson Plans API Endpoints
app.get('/api/groups/:groupId/lesson-plans', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const date = (req.query.date || '').toString().trim();
    
    let query = { groupId: { $in: groupIdVariants(groupId) } };
    if (date && !Number.isNaN(Date.parse(date))) {
      const startDate = new Date(date);
      const endDate = new Date(date);
      endDate.setDate(endDate.getDate() + 1);
      query.date = { $gte: startDate.toISOString(), $lt: endDate.toISOString() };
    }
    
    const plans = await lessonPlansCollection.find(query).sort({ date: -1, startTime: -1 }).toArray();
    return res.json(plans.map(sanitizeLessonPlanForResponse));
  } catch (error) {
    console.error('GET lesson plans failed:', error);
    return res.status(500).json({ message: 'Unable to load lesson plans.' });
  }
});

app.post('/api/groups/:groupId/lesson-plans', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const body = req.body || {};
    const values = ['date', 'subject', 'topic', 'startTime', 'endTime'];
    const plan = Object.fromEntries([...values, 'learningObjectives', 'notes', 'room', 'status', 'completionNotes'].map((field) => [field, (body[field] || '').toString().trim()]));
    plan.teacher = (body.teacher || '').toString().trim();
    
    if (!groupId || values.some((field) => !plan[field])) {
      return res.status(422).json({ message: 'Date, subject, topic, start time, and end time are required.' });
    }
    
    if (Number.isNaN(Date.parse(plan.date))) {
      return res.status(422).json({ message: 'Invalid date format.' });
    }
    
    const now = new Date().toISOString();
    const result = await lessonPlansCollection.insertOne({ 
      groupId, 
      ...plan, 
      date: plan.date,
      status: plan.status || 'Planned',
      teacher: plan.teacher,
      attachments: Array.isArray(body.attachments) ? body.attachments.map((item) => item.toString()) : [],
      createdAt: now, 
      updatedAt: now 
    });
    return res.status(201).json(sanitizeLessonPlanForResponse(await lessonPlansCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST lesson plan failed:', error);
    return res.status(500).json({ message: 'Unable to save lesson plan.' });
  }
});

app.put('/api/groups/:groupId/lesson-plans/:planId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const planId = (req.params.planId || '').trim();
    const body = req.body || {};
    const values = ['date', 'subject', 'topic', 'startTime', 'endTime'];
    const plan = Object.fromEntries([...values, 'learningObjectives', 'notes', 'room', 'status', 'completionNotes'].map((field) => [field, (body[field] || '').toString().trim()]));
    plan.teacher = (body.teacher || '').toString().trim();
    
    if (values.some((field) => !plan[field])) {
      return res.status(422).json({ message: 'Date, subject, topic, start time, and end time are required.' });
    }
    
    if (Number.isNaN(Date.parse(plan.date))) {
      return res.status(422).json({ message: 'Invalid date format.' });
    }
    
    const selector = { groupId: { $in: groupIdVariants(groupId) }, ...recordIdSelector(planId) };
    const update = {
      date: plan.date,
      subject: plan.subject,
      topic: plan.topic,
      startTime: plan.startTime,
      endTime: plan.endTime,
      teacher: plan.teacher,
      learningObjectives: plan.learningObjectives,
      notes: plan.notes,
      room: plan.room,
      status: plan.status || 'Planned',
      attachments: Array.isArray(body.attachments) ? body.attachments.map((item) => item.toString()) : [],
      completionNotes: plan.completionNotes,
      updatedAt: new Date().toISOString(),
    };
    const result = await lessonPlansCollection.updateOne(selector, { $set: update });
    if (!result.matchedCount) return res.status(404).json({ message: 'Lesson plan not found.' });
    return res.json(sanitizeLessonPlanForResponse(await lessonPlansCollection.findOne(selector)));
  } catch (error) {
    console.error('PUT lesson plan failed:', error);
    return res.status(500).json({ message: 'Unable to update lesson plan.' });
  }
});

app.delete('/api/groups/:groupId/lesson-plans/:planId', async (req, res) => {
  try {
    await connectMongo();
    const selector = { groupId: { $in: groupIdVariants((req.params.groupId || '').trim()) }, ...recordIdSelector(req.params.planId) };
    const result = await lessonPlansCollection.deleteOne(selector);
    if (!result.deletedCount) return res.status(404).json({ message: 'Lesson plan not found.' });
    return res.sendStatus(204);
  } catch (error) {
    console.error('DELETE lesson plan failed:', error);
    return res.status(500).json({ message: 'Unable to delete lesson plan.' });
  }
});

app.post('/api/groups/:groupId/homework', async (req, res) => {
  try {
    await connectMongo();
    const requestedGroupId = (req.params.groupId || '').trim();
    const group = await findGroupByReference(requestedGroupId);
    if (!group) return res.status(404).json({ message: 'Group not found.' });
    const body = req.body || {};
    const subject = (body.subject || '').toString().trim();
    const message = (body.message || '').toString().trim();
    const date = (body.date || '').toString().trim();
    if (!subject || !message || !date || Number.isNaN(Date.parse(date))) {
      return res.status(422).json({ message: 'Date, subject, and message are required.' });
    }
    const now = new Date().toISOString();
    const record = {
      groupId: requestedGroupId,
      date,
      subject,
      message,
      sendToStudents: body.sendToStudents === true,
      sendToTeachers: body.sendToTeachers === true,
      commentsAllowed: body.commentsAllowed !== false,
      attachments: Array.isArray(body.attachments) ? body.attachments.map((item) => item.toString()) : [],
      title: (body.title || '').toString().trim(),
      dueDate: body.dueDate ? String(body.dueDate) : null,
      priority: ['Low', 'Medium', 'High'].includes(body.priority) ? body.priority : 'Medium',
      createdAt: now,
      updatedAt: now,
    };
    const result = await homeworkCollection.insertOne(record);
    const saved = await homeworkCollection.findOne({ _id: result.insertedId });
    return res.status(201).json({ ...sanitizeTodayInClassForResponse(saved), isHomework: true });
  } catch (error) {
    console.error('POST /api/groups/:groupId/homework failed:', error);
    return res.status(500).json({ message: 'Unable to save Homework.' });
  }
});

app.put('/api/groups/:groupId/homework/:recordId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const recordId = (req.params.recordId || '').trim();
    const body = req.body || {};
    const date = (body.date || '').toString().trim();
    const subject = (body.subject || '').toString().trim();
    const message = (body.message || '').toString().trim();
    if (!groupId || !recordId || !date || Number.isNaN(Date.parse(date)) || !subject || !message) {
      return res.status(422).json({ message: 'Date, subject, and message are required.' });
    }
    const selector = {
      groupId: { $in: groupIdVariants(groupId) },
      ...recordIdSelector(recordId),
    };
    const update = {
      date,
      subject,
      message,
      sendToStudents: body.sendToStudents === true,
      sendToTeachers: body.sendToTeachers === true,
      commentsAllowed: body.commentsAllowed !== false,
      attachments: Array.isArray(body.attachments) ? body.attachments.map((item) => item.toString()) : [],
      title: (body.title || '').toString().trim(),
      dueDate: body.dueDate ? String(body.dueDate) : null,
      priority: ['Low', 'Medium', 'High'].includes(body.priority) ? body.priority : 'Medium',
      updatedAt: new Date().toISOString(),
    };
    const result = await homeworkCollection.updateOne(selector, { $set: update });
    if (!result.matchedCount) return res.status(404).json({ message: 'Homework record not found.' });
    const saved = await homeworkCollection.findOne(selector);
    return res.json({ ...sanitizeTodayInClassForResponse(saved), isHomework: true });
  } catch (error) {
    console.error('PUT /api/groups/:groupId/homework/:recordId failed:', error);
    return res.status(500).json({ message: 'Unable to update Homework.' });
  }
});

app.delete('/api/groups/:groupId/homework/:recordId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const selector = {
      groupId: { $in: groupIdVariants(groupId) },
      ...recordIdSelector(req.params.recordId),
    };
    const result = await homeworkCollection.deleteOne(selector);
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Homework record not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/groups/:groupId/homework/:recordId failed:', error);
    return res.status(500).json({ message: 'Unable to delete Homework.' });
  }
});

app.post('/api/staff-uploadhw', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const date = String(body.date || '').trim();
    const subject = String(body.subject || '').trim();
    const message = String(body.message || '').trim();
    const groupId = String(body.groupId || '').trim();
    if (!date || Number.isNaN(Date.parse(date)) || !subject || !message || !groupId) {
      return res.status(422).json({ message: 'Date, group, subject, and message are required.' });
    }
    const now = new Date().toISOString();
    const auth = req.auth || verifyAuthToken(readAuthToken(req)) || {};
    const record = {
      groupId,
      groupName: String(body.groupName || '').trim(),
      schoolId: String(body.schoolId || 'default-school').trim() || 'default-school',
      date,
      subject,
      message,
      title: String(body.title || '').trim(),
      dueDate: body.dueDate ? String(body.dueDate) : null,
      priority: ['Low', 'Medium', 'High'].includes(body.priority) ? body.priority : 'Medium',
      sendToStudents: body.sendToStudents === true,
      sendToTeachers: body.sendToTeachers === true,
      commentsAllowed: body.commentsAllowed !== false,
      attachments: Array.isArray(body.attachments) ? body.attachments.map((item) => String(item)) : [],
      createdBy: auth.userId || '',
      staffId: auth.userId || '',
      createdAt: now,
      updatedAt: now,
    };
    const result = await staffUploadHomeworkCollection.insertOne(record);
    const saved = await staffUploadHomeworkCollection.findOne({ _id: result.insertedId });
    return res.status(201).json({ ...sanitizeTodayInClassForResponse(saved), groupName: saved.groupName, schoolId: saved.schoolId, createdBy: saved.createdBy });
  } catch (error) {
    console.error('POST /api/staff-uploadhw failed:', error);
    return res.status(500).json({ message: 'Unable to save staff homework.' });
  }
});

app.post('/api/groups/:groupId/today-in-class', async (req, res) => {
  try {
    await connectMongo();
    const requestedGroupId = (req.params.groupId || '').trim();
    const group = await findGroupByReference(requestedGroupId);
    if (!group) return res.status(404).json({ message: 'Group not found.' });

    const body = req.body || {};
    const subject = (body.subject || '').toString().trim();
    const message = (body.message || '').toString().trim();
    const date = (body.date || '').toString().trim();
    if (!subject || !message || !date || Number.isNaN(Date.parse(date))) {
      return res.status(422).json({ message: 'Date, subject, and message are required.' });
    }

    const now = new Date().toISOString();
    const record = {
      groupId: requestedGroupId,
      date,
      subject,
      message,
      sendToStudents: body.sendToStudents === true,
      sendToTeachers: body.sendToTeachers === true,
      commentsAllowed: body.commentsAllowed !== false,
      isHomework: body.isHomework === true,
      attachments: Array.isArray(body.attachments) ? body.attachments.map((item) => item.toString()) : [],
      topic: (body.topic || '').toString().trim(),
      status: (body.status || '').toString().trim(),
      teacherNotes: (body.teacherNotes || '').toString().trim(),
      startTime: (body.startTime || '').toString().trim(),
      endTime: (body.endTime || '').toString().trim(),
      createdAt: now,
      updatedAt: now,
    };
    const result = await todayInClassCollection.insertOne(record);
    const saved = await todayInClassCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeTodayInClassForResponse(saved));
  } catch (error) {
    console.error('POST /api/groups/:groupId/today-in-class failed:', error);
    return res.status(500).json({ message: 'Unable to save Today in Class.' });
  }
});

app.put('/api/groups/:groupId/today-in-class/:recordId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const recordId = (req.params.recordId || '').trim();
    const body = req.body || {};
    const date = (body.date || '').toString().trim();
    const subject = (body.subject || '').toString().trim();
    const message = (body.message || '').toString().trim();
    if (!groupId || !recordId || !date || Number.isNaN(Date.parse(date)) || !subject || !message) {
      return res.status(422).json({ message: 'Date, subject, and message are required.' });
    }

    const selector = {
      groupId: { $in: groupIdVariants(groupId) },
      ...recordIdSelector(recordId),
    };
    const update = {
      date,
      subject,
      message,
      sendToStudents: body.sendToStudents === true,
      sendToTeachers: body.sendToTeachers === true,
      commentsAllowed: body.commentsAllowed !== false,
      isHomework: body.isHomework === true,
      attachments: Array.isArray(body.attachments) ? body.attachments.map((item) => item.toString()) : [],
      topic: (body.topic || '').toString().trim(),
      status: (body.status || '').toString().trim(),
      teacherNotes: (body.teacherNotes || '').toString().trim(),
      startTime: (body.startTime || '').toString().trim(),
      endTime: (body.endTime || '').toString().trim(),
      updatedAt: new Date().toISOString(),
    };
    const result = await todayInClassCollection.updateOne(selector, { $set: update });
    if (!result.matchedCount) return res.status(404).json({ message: 'Today in Class record not found.' });
    const saved = await todayInClassCollection.findOne(selector);
    return res.json(sanitizeTodayInClassForResponse(saved));
  } catch (error) {
    console.error('PUT /api/groups/:groupId/today-in-class/:recordId failed:', error);
    return res.status(500).json({ message: 'Unable to update Today in Class.' });
  }
});

app.delete('/api/groups/:groupId/today-in-class/:recordId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const result = await todayInClassCollection.deleteOne({
      groupId: { $in: groupIdVariants(groupId) },
      ...recordIdSelector(req.params.recordId),
    });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Today in Class record not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/groups/:groupId/today-in-class/:recordId failed:', error);
    return res.status(500).json({ message: 'Unable to delete Today in Class.' });
  }
});

app.get('/api/groups/:groupId/messages', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const messages = await groupMessagesCollection
      .find(
        { groupId: { $in: groupIdVariants(groupId) } },
        { projection: GROUP_MESSAGE_PROJECTION },
      )
      .sort({ createdAt: -1 })
      .toArray();

    const messageKeys = messages
      .map((message) => message.id || (message._id ? message._id.toString() : ''))
      .filter(Boolean);
    const comments = messageKeys.length === 0
      ? []
      : await groupMessageCommentsCollection
          .find({
            groupId: { $in: groupIdVariants(groupId) },
            messageId: { $in: messageKeys },
          }, { projection: GROUP_MESSAGE_COMMENT_PROJECTION })
          .sort({ createdAt: 1 })
          .toArray();
    const commentsByMessage = new Map();
    for (const comment of comments) {
      const messageComments = commentsByMessage.get(comment.messageId) || [];
      messageComments.push(comment);
      commentsByMessage.set(comment.messageId, messageComments);
    }

    const hydrated = messages.map((message) => {
      const messageKey = message.id || (message._id ? message._id.toString() : '');
      const messageComments = commentsByMessage.get(messageKey) || [];
      return {
        ...message,
        likedBy: Array.isArray(message.likedBy) ? message.likedBy : [],
        comments: messageComments.map((comment) => ({
          id: comment._id ? comment._id.toString() : comment.id || null,
          studentId: comment.studentId || '',
          studentName: comment.studentName || 'Student',
          text: comment.text || comment.comment || '',
          createdAt: comment.createdAt || new Date().toISOString(),
        })),
      };
    });

    return res.json(hydrated.map(sanitizeGroupMessageForResponse));
  } catch (error) {
    console.error('GET /api/groups/:groupId/messages failed:', error);
    return res.status(500).json({ message: 'Unable to load messages.' });
  }
});

app.post('/api/groups/:groupId/messages/:messageId/like', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const messageId = (req.params.messageId || '').trim();
    const userId = String(req.auth.userId || '').trim();

    if (!groupId || !messageId || !userId) {
      return res.status(422).json({ message: 'groupId and messageId are required.' });
    }

    let selector;
    try {
      selector = { _id: new ObjectId(messageId), groupId: { $in: groupIdVariants(groupId) } };
    } catch (_) {
      selector = { id: messageId, groupId: { $in: groupIdVariants(groupId) } };
    }

    const message = await groupMessagesCollection.findOne(selector, {
      projection: { _id: 1, likedBy: 1 },
    });
    if (!message) {
      return res.status(404).json({ message: 'Message not found.' });
    }

    const likedBy = Array.isArray(message.likedBy) ? message.likedBy.filter((entry) => entry && entry.toString().trim()) : [];
    const alreadyLiked = likedBy.some((entry) => entry.toString() === userId);
    const nextLikedBy = alreadyLiked
      ? likedBy.filter((entry) => entry.toString() !== userId)
      : [...new Set([...likedBy, userId])];

    const result = await groupMessagesCollection.updateOne(selector, {
      $set: { likedBy: nextLikedBy, updatedAt: new Date().toISOString() },
    });

    if (!result.matchedCount) {
      return res.status(404).json({ message: 'Message not found.' });
    }

    return res.json({
      liked: !alreadyLiked,
      likeCount: nextLikedBy.length,
      likedBy: nextLikedBy,
    });
  } catch (error) {
    console.error('POST /api/groups/:groupId/messages/:messageId/like failed:', error);
    return res.status(500).json({ message: 'Unable to toggle like.' });
  }
});

app.get('/api/groups/:groupId/messages/:messageId/comments', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const messageId = (req.params.messageId || '').trim();

    const comments = await groupMessageCommentsCollection
      .find(
        { groupId: { $in: groupIdVariants(groupId) }, messageId },
        { projection: GROUP_MESSAGE_COMMENT_PROJECTION },
      )
      .sort({ createdAt: 1 })
      .toArray();

    return res.json(comments.map((comment) => ({
      id: comment._id ? comment._id.toString() : comment.id || null,
      messageId: comment.messageId || messageId,
      groupId: comment.groupId || groupId,
      studentId: comment.studentId || '',
      studentName: comment.studentName || 'Student',
      comment: comment.comment || '',
      text: comment.comment || comment.text || '',
      createdAt: comment.createdAt || null,
      updatedAt: comment.updatedAt || comment.createdAt || null,
    })));
  } catch (error) {
    console.error('GET /api/groups/:groupId/messages/:messageId/comments failed:', error);
    return res.status(500).json({ message: 'Unable to load comments.' });
  }
});

app.post('/api/groups/:groupId/messages/:messageId/comments', requireRecipientRole('student'), async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const messageId = (req.params.messageId || '').trim();
    const userId = String(req.auth.userId || '').trim();
    const studentName = String(req.auth.email || req.auth.userId || '').trim();
    const text = (req.body.comment || req.body.text || '').toString().trim();

    if (!groupId || !messageId || !userId || !text) {
      return res.status(422).json({ message: 'messageId, userId, and comment text are required.' });
    }
    const saved = await groupMessageCommentsCollection.insertOne({
      messageId,
      groupId,
      studentId: userId,
      studentName: studentName || 'Student',
      comment: text,
      text,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const created = await groupMessageCommentsCollection.findOne(
      { _id: saved.insertedId },
      { projection: GROUP_MESSAGE_COMMENT_PROJECTION },
    );
    return res.status(201).json({
      id: created?._id ? created._id.toString() : null,
      messageId,
      groupId,
      studentId: userId,
      studentName: created?.studentName || studentName || 'Student',
      comment: created?.comment || text,
      text: created?.comment || text,
      createdAt: created?.createdAt || null,
      updatedAt: created?.updatedAt || null,
    });
  } catch (error) {
    console.error('POST /api/groups/:groupId/messages/:messageId/comments failed:', error);
    return res.status(500).json({ message: 'Unable to add comment.' });
  }
});

app.put('/api/groups/:groupId/messages/:messageId/comments/:commentId', requireRecipientRole(['student', 'staff', 'admin']), async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const messageId = (req.params.messageId || '').trim();
    const commentId = (req.params.commentId || '').trim();
    const userId = String(req.auth.userId || '').trim();
    const text = (req.body.comment || req.body.text || '').toString().trim();

    if (!userId || !text) return res.status(422).json({ message: 'Comment text is required.' });

    let selector;
    try {
      selector = { _id: new ObjectId(commentId), groupId: { $in: groupIdVariants(groupId) }, messageId };
    } catch (_) {
      selector = { id: commentId, groupId: { $in: groupIdVariants(groupId) }, messageId };
    }
    if (req.auth.role === 'student') selector.studentId = userId;

    const result = await groupMessageCommentsCollection.updateOne(selector, {
      $set: { comment: text, text, updatedAt: new Date().toISOString() },
    });
    if (!result.matchedCount) return res.status(404).json({ message: 'Comment not found.' });

    const updated = await groupMessageCommentsCollection.findOne(
      selector,
      { projection: GROUP_MESSAGE_COMMENT_PROJECTION },
    );
    return res.json({
      id: updated?._id ? updated._id.toString() : updated?.id || null,
      messageId: updated?.messageId || messageId,
      groupId: updated?.groupId || groupId,
      studentId: updated?.studentId || userId,
      studentName: updated?.studentName || 'Student',
      comment: updated?.comment || text,
      text: updated?.comment || text,
      createdAt: updated?.createdAt || null,
      updatedAt: updated?.updatedAt || null,
    });
  } catch (error) {
    console.error('PUT /api/groups/:groupId/messages/:messageId/comments/:commentId failed:', error);
    return res.status(500).json({ message: 'Unable to update comment.' });
  }
});

app.delete('/api/groups/:groupId/messages/:messageId/comments/:commentId', requireRecipientRole(['student', 'staff', 'admin']), async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const messageId = (req.params.messageId || '').trim();
    const commentId = (req.params.commentId || '').trim();
    const userId = String(req.auth.userId || '').trim();

    let selector;
    try {
      selector = { _id: new ObjectId(commentId), groupId: { $in: groupIdVariants(groupId) }, messageId };
    } catch (_) {
      selector = { id: commentId, groupId: { $in: groupIdVariants(groupId) }, messageId };
    }
    if (req.auth.role === 'student') selector.studentId = userId;

    const result = await groupMessageCommentsCollection.deleteOne(selector);
    if (!result.deletedCount) return res.status(404).json({ message: 'Comment not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/groups/:groupId/messages/:messageId/comments/:commentId failed:', error);
    return res.status(500).json({ message: 'Unable to delete comment.' });
  }
});

app.post('/api/groups/:groupId/messages', requireRecipientRole('student'), async (req, res) => {
  try {
    await connectMongo();
    const requestedGroupId = (req.params.groupId || '').trim();
    if (!requestedGroupId) {
      return res.status(422).json({ message: 'Current group ID is required.' });
    }

    const group = await findGroupByReference(requestedGroupId);
    if (!group) return res.status(404).json({ message: 'Group not found.' });

    const body = req.body || {};
    const content = (body.content || body.message || '').toString().trim();
    const title = (body.title || '').toString().trim();
    const category = (body.category || body.messageType || '').toString().trim();
    if (!content || !title || !category) {
      return res.status(422).json({ message: 'Title, message, and message type are required.' });
    }

    const senderId = String(req.auth.userId || '').trim();
    const verifiedUser = await findCredentialByUserId(senderId, 'student');
    if (!verifiedUser) {
      return res.status(403).json({ message: 'Student account not found.' });
    }

    const studentRecord = await studentInfoCollection.findOne({ studentId: senderId });
    const senderName = (body.senderName || studentRecord?.name || '').toString().trim() || verifiedUser.email?.split('@')[0] || 'Student';
    const senderEmail = (body.senderEmail || verifiedUser.email || '').toString().trim();
    const allowComments = body.allowComments !== undefined ? body.allowComments !== false : body.commentsAllowed !== false;
    const now = new Date().toISOString();
    const message = {
      groupId: requestedGroupId,
      groupName: (body.groupName || group.name || '').toString().trim(),
      title,
      content,
      message: content,
      authorId: senderId,
      createdBy: senderId,
      authorRole: 'student',
      senderId,
      senderRole: 'student',
      senderName,
      senderEmail,
      category,
      messageType: category,
      priority: (body.priority || 'Normal').toString().trim(),
      audience: Array.isArray(body.audience) ? body.audience : [],
      target: (body.target || '').toString().trim(),
      imageUrl: (body.imageUrl || null),
      expiryDate: (body.expiryDate || null),
      approved: body.approved === true,
      approvedById: (body.approvedById || '').toString().trim(),
      commentsAllowed: allowComments,
      allowComments,
      likedBy: [],
      comments: [],
      createdAt: now,
      updatedAt: now,
    };
    const result = await groupMessagesCollection.insertOne(message);
    const saved = await groupMessagesCollection.findOne(
      { _id: result.insertedId },
      { projection: GROUP_MESSAGE_PROJECTION },
    );
    return res.status(201).json(sanitizeGroupMessageForResponse(saved));
  } catch (error) {
    console.error('POST /api/groups/:groupId/messages failed:', error);
    return res.status(500).json({ message: 'Unable to save message.' });
  }
});

app.put('/api/groups/:groupId/messages/:messageId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const messageId = (req.params.messageId || '').trim();
    const body = req.body || {};
    
    const content = (body.content || body.message || '').toString().trim();
    const title = (body.title || '').toString().trim();
    const category = (body.category || body.messageType || '').toString().trim();
    if (!content || !title || !category) {
      return res.status(422).json({ message: 'Title, message, and message type are required.' });
    }

    const allowComments = body.allowComments !== undefined ? body.allowComments !== false : body.commentsAllowed !== false;
    const selector = { groupId: { $in: groupIdVariants(groupId) } };
    try {
      selector._id = new ObjectId(messageId);
    } catch (_) {
      selector.id = messageId;
    }

    const now = new Date().toISOString();
    const update = {
      title,
      content,
      message: content,
      category,
      messageType: category,
      priority: (body.priority || 'Normal').toString().trim(),
      audience: Array.isArray(body.audience) ? body.audience : [],
      target: (body.target || '').toString().trim(),
      imageUrl: (body.imageUrl || null),
      expiryDate: (body.expiryDate || null),
      commentsAllowed: allowComments,
      allowComments,
      updatedAt: now,
    };
    
    const result = await groupMessagesCollection.updateOne(selector, { $set: update });
    if (!result.matchedCount) return res.status(404).json({ message: 'Message not found.' });
    
    const saved = await groupMessagesCollection.findOne(
      selector,
      { projection: GROUP_MESSAGE_PROJECTION },
    );
    return res.json(sanitizeGroupMessageForResponse(saved));
  } catch (error) {
    console.error('PUT /api/groups/:groupId/messages/:messageId failed:', error);
    return res.status(500).json({ message: 'Unable to update message.' });
  }
});

app.delete('/api/groups/:groupId/messages/:messageId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    let result;
    try {
      result = await groupMessagesCollection.deleteOne({
        _id: new ObjectId(req.params.messageId),
        groupId: { $in: groupIdVariants(groupId) },
      });
    } catch (_) {
      result = await groupMessagesCollection.deleteOne({
        id: req.params.messageId,
        groupId: { $in: groupIdVariants(groupId) },
      });
    }
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Message not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/groups/:groupId/messages/:messageId failed:', error);
    return res.status(500).json({ message: 'Unable to delete message.' });
  }
});

app.post('/api/groups', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const name = (body.name || '').toString().trim();
    const groupId = (body.id || body.groupId || '').toString().trim();
    const type = (body.type || 'Other').toString().trim();
    const description = (body.description || body.code || '').toString().trim();
    const status = (body.status || 'Active').toString().trim();
    const year = (body.year || '').toString().trim();
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';

    if (!name || !groupId || !type || !description || !year) {
      return res.status(422).json({ message: 'All fields are required.' });
    }

    const exists = await groupsCollection.findOne({ id: groupId });
    if (exists) {
      return res.status(409).json({ message: 'Group ID already exists' });
    }

    const totalCount = await groupsCollection.countDocuments();
    const createdAt = new Date().toISOString();
    const toSave = {
      name,
      id: groupId,
      type,
      description,
      code: description,
      schoolId,
      status,
      year,
      order: totalCount + 1,
      createdAt,
      updatedAt: createdAt,
      students: [],
      teachers: [],
    };

    const result = await groupsCollection.insertOne(toSave);
    const saved = await groupsCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeGroupForResponse(saved));
  } catch (error) {
    console.error('POST /api/groups failed:', error);
    return res.status(500).json({ message: 'Unable to create group.' });
  }
});

app.put('/api/groups/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const idParam = req.params.id;
    const body = req.body || {};
    const name = (body.name || '').toString().trim();
    const groupId = (body.id || body.groupId || '').toString().trim();
    const type = (body.type || 'Other').toString().trim();
    const description = (body.description || body.code || '').toString().trim();
    const status = (body.status || 'Active').toString().trim();
    const year = (body.year || '').toString().trim();
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';

    if (!name || !groupId || !type || !description || !year) {
      return res.status(422).json({ message: 'All fields are required.' });
    }

    let existing;
    try {
      existing = await groupsCollection.findOne({ _id: new ObjectId(idParam) });
    } catch (_) {
      existing = await groupsCollection.findOne({ id: idParam });
    }

    if (!existing) {
      return res.status(404).json({ message: 'Group not found.' });
    }

    const existingType = String(existing.type || '').trim().toLowerCase();
    if (type === 'class' && existingType !== 'class') {
      return res.status(404).json({ message: 'Record does not belong to the requested type.' });
    }
    if (existingType === 'class' && (existing.schoolId || 'default-school') !== schoolId) {
      return res.status(404).json({ message: 'Class not found.' });
    }

    const duplicate = await groupsCollection.findOne({ id: groupId, _id: { $ne: existing._id } });
    if (duplicate) {
      return res.status(409).json({ message: 'Group ID already exists' });
    }

    const updatedAt = new Date().toISOString();
    const updatedDoc = {
      name,
      id: groupId,
      type,
      description,
      code: description,
      schoolId: existing.schoolId || schoolId,
      status,
      year,
      updatedAt,
      students: Array.isArray(body.students)
        ? body.students
        : (Array.isArray(existing.students) ? existing.students : []),
      teachers: Array.isArray(body.teachers)
        ? body.teachers
        : (Array.isArray(existing.teachers) ? existing.teachers : []),
    };

    await groupsCollection.updateOne({ _id: existing._id }, { $set: updatedDoc });
    const saved = await groupsCollection.findOne({ _id: existing._id });
    return res.json(sanitizeGroupForResponse(saved));
  } catch (error) {
    console.error('PUT /api/groups/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update group.' });
  }
});

app.delete('/api/groups/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const idParam = req.params.id;
    let existing;
    try {
      existing = await groupsCollection.findOne({ _id: new ObjectId(idParam) });
    } catch (_) {
      existing = await groupsCollection.findOne({ id: idParam });
    }

    if (!existing) {
      return res.status(404).json({ message: 'Group not found.' });
    }

    const requestedType = String(req.query.type || '').trim().toLowerCase();
    const existingType = String(existing.type || '').trim().toLowerCase();
    const schoolId = String(req.query.schoolId || 'default-school').trim() || 'default-school';
    if (requestedType && requestedType === 'class' && existingType !== 'class') {
      return res.status(404).json({ message: 'Record does not belong to the requested type.' });
    }
    if (existingType === 'class' && (existing.schoolId || 'default-school') !== schoolId) {
      return res.status(404).json({ message: 'Class not found.' });
    }

    await groupsCollection.deleteOne({ _id: existing._id });
    await renumberGroups();
    return res.json({ success: true, message: 'Group deleted successfully' });
  } catch (error) {
    console.error('DELETE /api/groups/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete group.' });
  }
});

const userManagementRepository = {
  async list(role) {
    await connectMongo();
    return listCredentials(role);
  },
  async findById(id) {
    await connectMongo();
    return findCredentialById(id);
  },
  async findByIdentity(userId, role) {
    await connectMongo();
    const user = await findCredentialForAuthentication(userId, role);
    return isCredentialDocumentAllowed(user) ? user : null;
  },
  async findConflict(filter) {
    await connectMongo();
    return findCredentialConflict(filter);
  },
  async create(user) {
    await connectMongo();
    const collection = credentialCollectionForRole(user.role);
    const result = await collection.insertOne(user);
    return collection.findOne({ _id: result.insertedId });
  },
  async update(found, updates) {
    const { credential, collection } = found;
    const result = await collection.updateOne({ _id: credential._id }, { $set: updates });
    if (result.matchedCount !== 1) {
      throw new Error('User changed while the update was being applied.');
    }
    return collection.findOne({ _id: credential._id });
  },
  async remove(found) {
    return found.collection.deleteOne({ _id: found.credential._id });
  },
};

const authenticateUser = createAuthenticate({
  secret: authSecret,
  loadUser: (userId, role) => userManagementRepository.findByIdentity(userId, role),
});

function optionalAuthenticateUser(req, res, next) {
  if (!req.get('Authorization')) return next();
  return authenticateUser(req, res, next);
}

app.use('/api/users', createUserManagementRouter({
  express,
  authenticate: authenticateUser,
  repository: userManagementRepository,
  bcrypt,
}));

// Staff handbook CRUD
app.get('/api/school-handbook/:schoolId', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const handbook = await schoolHandbookCollection.findOne({ schoolId: req.params.schoolId, handbookId: 'staff-handbook' });
    if (!handbook) {
      const now = new Date().toISOString();
      const result = await schoolHandbookCollection.insertOne({ schoolId: req.params.schoolId, handbookId: 'staff-handbook', title: 'Staff Handbook', shortDescription: 'Important information and policies for staff.', category: 'Staff Handbook', displayOrder: 1, overview: 'This handbook contains the information, expectations, and procedures that support staff in their day-to-day work at the school. Please read each section carefully and contact the school office when additional guidance is needed.', sections: [{ id: 'introduction', title: 'Introduction', content: '', order: 1 }, { id: 'responsibilities', title: 'Responsibilities', content: '', order: 2 }, { id: 'procedures', title: 'School Procedures', content: '', order: 3 }, { id: 'contacts', title: 'Useful Contacts', content: '', order: 4 }], contacts: [], documentUrl: '', documentName: '', isActive: true, createdAt: now, updatedAt: now });
      return res.json(sanitizeHandbookForResponse(await schoolHandbookCollection.findOne({ _id: result.insertedId })));
    }
    return res.json(sanitizeHandbookForResponse(handbook));
  } catch (error) {
    console.error('GET /api/school-handbook/:schoolId failed:', error);
    return res.status(500).json({ message: 'Unable to load the staff handbook.' });
  }
});

app.post('/api/school-handbook', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    if (!String(body.schoolId || '').trim()) return res.status(422).json({ message: 'schoolId is required.' });
    const now = new Date().toISOString();
    const document = {
      schoolId: String(body.schoolId).trim(), handbookId: 'staff-handbook',
      sections: Array.isArray(body.sections) ? body.sections : [], updatedAt: now, createdAt: now,
    };
    const result = await schoolHandbookCollection.insertOne(document);
    return res.status(201).json(sanitizeHandbookForResponse(await schoolHandbookCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST /api/school-handbook failed:', error);
    return res.status(500).json({ message: 'Unable to create the staff handbook.' });
  }
});

app.put('/api/school-handbook/:handbookId', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const id = new ObjectId(req.params.handbookId);
    const body = req.body || {};
    if (!String(body.schoolId || '').trim()) return res.status(422).json({ message: 'schoolId is required.' });
    const updates = {
      schoolId: String(body.schoolId).trim(), sections: Array.isArray(body.sections) ? body.sections : [], updatedAt: new Date().toISOString(),
    };
    const result = await schoolHandbookCollection.updateOne({ _id: id }, { $set: updates });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Staff handbook not found.' });
    return res.json(sanitizeHandbookForResponse(await schoolHandbookCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PUT /api/school-handbook/:handbookId failed:', error);
    return res.status(400).json({ message: 'Unable to update the staff handbook.' });
  }
});

app.delete('/api/school-handbook/:handbookId', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await schoolHandbookCollection.deleteOne({ _id: new ObjectId(req.params.handbookId) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Staff handbook not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/school-handbook/:handbookId failed:', error);
    return res.status(400).json({ message: 'Unable to delete the staff handbook.' });
  }
});

// Demography CRUD
app.get('/api/demography', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const items = await demographyCollection.find({}).sort({ createdAt: -1, _id: -1 }).toArray();
    const visibleItems = req.auth.role === 'admin'
      ? items
      : (await Promise.all(items.map(async (item) => {
        const group = await findAccessGroupByReference(item.groupId || '');
        return group && await staffHasGroupAccess(req.auth, item.groupId, group) ? item : null;
      }))).filter(Boolean);
    return res.json(visibleItems.map(sanitizeDemographyForResponse));
  } catch (error) {
    console.error('GET /api/demography failed:', error);
    return res.status(500).json({ message: 'Unable to load demography.' });
  }
});

app.get(
  '/api/demography/group/:groupId',
  requireRecipientRole(['admin', 'staff']),
  requireGroupAccess,
  async (req, res) => {
    try {
      await connectMongo();
      const groupId = String(req.params.groupId || '').trim();
      if (!groupId) return res.status(422).json({ message: 'Group ID is required.' });
      const items = await demographyCollection.find({ groupId }).sort({ createdAt: -1, _id: -1 }).toArray();
      return res.json(items.map(sanitizeDemographyForResponse));
    } catch (error) {
      console.error('GET /api/demography/group/:groupId failed:', error);
      return res.status(500).json({ message: 'Unable to load group demography.' });
    }
  },
);

app.post('/api/demography', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const groupId = String(body.groupId || '').trim();
    const groupName = String(body.groupName || '').trim();
    const teachers = Array.isArray(body.teachers) ? body.teachers : [];
    const otherTeachers = Array.isArray(body.otherTeachers) ? body.otherTeachers : [];
    const students = Array.isArray(body.students) ? body.students : [];

    if (!groupName) return res.status(422).json({ message: 'Group Name is required.' });
    if (students.length === 0 || !students.some((item) => String(item && item.name ? item.name : '').trim())) {
      return res.status(422).json({ message: 'At least one student is required.' });
    }

    const now = new Date().toISOString();
    const payload = {
      groupId: groupId || `group-${Date.now()}`,
      groupName,
      teachers: teachers.map((teacher) => ({
        name: String((teacher && teacher.name) || '').trim(),
        staffId: String((teacher && teacher.staffId) || '').trim(),
      })).filter((teacher) => teacher.name),
      otherTeachers: otherTeachers.map((teacher) => ({
        name: String((teacher && teacher.name) || '').trim(),
        staffId: String((teacher && teacher.staffId) || '').trim(),
      })).filter((teacher) => teacher.name),
      students: students.map((student) => ({
        name: String((student && student.name) || '').trim(),
        studentId: String((student && student.studentId) || '').trim(),
      })).filter((student) => student.name),
      createdAt: now,
      updatedAt: now,
    };

    const result = await demographyCollection.insertOne(payload);
    const saved = await demographyCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeDemographyForResponse(saved));
  } catch (error) {
    console.error('POST /api/demography failed:', error);
    return res.status(500).json({ message: 'Unable to create demography.' });
  }
});

app.put('/api/demography/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const groupId = String(body.groupId || '').trim();
    const groupName = String(body.groupName || '').trim();
    const teachers = Array.isArray(body.teachers) ? body.teachers : [];
    const otherTeachers = Array.isArray(body.otherTeachers) ? body.otherTeachers : [];
    const students = Array.isArray(body.students) ? body.students : [];

    if (!groupName) return res.status(422).json({ message: 'Group Name is required.' });
    if (students.length === 0 || !students.some((item) => String(item && item.name ? item.name : '').trim())) {
      return res.status(422).json({ message: 'At least one student is required.' });
    }

    const payload = {
      groupId: groupId || `group-${Date.now()}`,
      groupName,
      teachers: teachers.map((teacher) => ({
        name: String((teacher && teacher.name) || '').trim(),
        staffId: String((teacher && teacher.staffId) || '').trim(),
      })).filter((teacher) => teacher.name),
      otherTeachers: otherTeachers.map((teacher) => ({
        name: String((teacher && teacher.name) || '').trim(),
        staffId: String((teacher && teacher.staffId) || '').trim(),
      })).filter((teacher) => teacher.name),
      students: students.map((student) => ({
        name: String((student && student.name) || '').trim(),
        studentId: String((student && student.studentId) || '').trim(),
      })).filter((student) => student.name),
      updatedAt: new Date().toISOString(),
    };

    const result = await demographyCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: payload },
    );

    if (result.matchedCount === 0) return res.status(404).json({ message: 'Demography not found.' });
    const updated = await demographyCollection.findOne({ _id: new ObjectId(req.params.id) });
    return res.json(sanitizeDemographyForResponse(updated));
  } catch (error) {
    console.error('PUT /api/demography/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update demography.' });
  }
});

app.delete('/api/demography/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await demographyCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Demography not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/demography/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete demography.' });
  }
});

// Library CRUD
app.get('/api/library', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const items = await libraryCollection.find({}).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json(items.map(sanitizeLibraryBookForResponse));
  } catch (error) {
    console.error('GET /api/library failed:', error);
    return res.status(500).json({ message: 'Unable to load library books.' });
  }
});

app.get('/api/library/:id', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const item = await libraryCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!item) return res.status(404).json({ message: 'Book not found.' });
    return res.json(sanitizeLibraryBookForResponse(item));
  } catch (error) {
    return res.status(404).json({ message: 'Book not found.' });
  }
});

app.post('/api/library', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const bookName = String(body.bookName || '').trim();
    const author = String(body.author || '').trim();
    const bookId = String(body.bookId || '').trim();
    const availability = body.availability === 'reserved' ? 'reserved' : 'available';
    if (!bookName || !author || !bookId) return res.status(422).json({ message: 'Book name, author, and book ID are required.' });
    const now = new Date().toISOString();
    const result = await libraryCollection.insertOne({
      bookName, author, bookId, publisher: String(body.publisher || '').trim(),
      availability, createdAt: now, updatedAt: now,
    });
    return res.status(201).json(sanitizeLibraryBookForResponse(await libraryCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST /api/library failed:', error);
    return res.status(500).json({ message: 'Unable to create the book.' });
  }
});

app.put('/api/library/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const bookName = String(body.bookName || '').trim();
    const author = String(body.author || '').trim();
    const bookId = String(body.bookId || '').trim();
    const availability = body.availability === 'reserved' ? 'reserved' : 'available';
    if (!bookName || !author || !bookId) return res.status(422).json({ message: 'Book name, author, and book ID are required.' });
    const result = await libraryCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { bookName, author, bookId, publisher: String(body.publisher || '').trim(), availability, updatedAt: new Date().toISOString() } },
    );
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Book not found.' });
    return res.json(sanitizeLibraryBookForResponse(await libraryCollection.findOne({ _id: new ObjectId(req.params.id) })));
  } catch (error) {
    console.error('PUT /api/library/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update the book.' });
  }
});

app.delete('/api/library/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await libraryCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Book not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/library/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete the book.' });
  }
});

// Social URL management
app.get('/api/social-url/facebook', async (req, res) => {
  try {
    await connectMongo();
    const item = await socialUrlCollection.findOne({ platform: 'facebook' });
    return res.json(sanitizeSocialUrlForResponse(item) || { platform: 'facebook', url: '' });
  } catch (error) {
    console.error('GET /api/social-url/facebook failed:', error);
    return res.status(500).json({ message: 'Unable to load Facebook link.' });
  }
});

app.post('/api/social-url/facebook', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const url = String((req.body || {}).url || '').trim();
    let parsed;
    try { parsed = new URL(url); } catch (_) {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(422).json({ message: 'Enter a valid http or https URL.' });
    }
    const now = new Date().toISOString();
    const saved = await socialUrlCollection.findOneAndUpdate(
      { platform: 'facebook' },
      { $set: { platform: 'facebook', url, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    return res.json(sanitizeSocialUrlForResponse(saved));
  } catch (error) {
    console.error('POST /api/social-url/facebook failed:', error);
    return res.status(500).json({ message: 'Unable to save Facebook link.' });
  }
});

app.get('/api/social-url/youtube', async (req, res) => {
  try {
    await connectMongo();
    const item = await socialUrlCollection.findOne({ platform: 'youtube' });
    return res.json(sanitizeSocialUrlForResponse(item) || { platform: 'youtube', url: '' });
  } catch (error) {
    console.error('GET /api/social-url/youtube failed:', error);
    return res.status(500).json({ message: 'Unable to load YouTube link.' });
  }
});

app.post('/api/social-url/youtube', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const url = String((req.body || {}).url || '').trim();
    let parsed;
    try { parsed = new URL(url); } catch (_) {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(422).json({ message: 'Enter a valid http or https URL.' });
    }
    const now = new Date().toISOString();
    const saved = await socialUrlCollection.findOneAndUpdate(
      { platform: 'youtube' },
      { $set: { platform: 'youtube', url, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    return res.json(sanitizeSocialUrlForResponse(saved));
  } catch (error) {
    console.error('POST /api/social-url/youtube failed:', error);
    return res.status(500).json({ message: 'Unable to save YouTube link.' });
  }
});

app.get('/api/social-url/instagram', async (req, res) => {
  try {
    await connectMongo();
    const item = await socialUrlCollection.findOne({ platform: 'instagram' });
    return res.json(sanitizeSocialUrlForResponse(item) || { platform: 'instagram', url: '' });
  } catch (error) {
    console.error('GET /api/social-url/instagram failed:', error);
    return res.status(500).json({ message: 'Unable to load Instagram link.' });
  }
});

app.post('/api/social-url/instagram', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const url = String((req.body || {}).url || '').trim();
    let parsed;
    try { parsed = new URL(url); } catch (_) {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(422).json({ message: 'Enter a valid http or https URL.' });
    }
    const now = new Date().toISOString();
    const saved = await socialUrlCollection.findOneAndUpdate(
      { platform: 'instagram' },
      { $set: { platform: 'instagram', url, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    return res.json(sanitizeSocialUrlForResponse(saved));
  } catch (error) {
    console.error('POST /api/social-url/instagram failed:', error);
    return res.status(500).json({ message: 'Unable to save Instagram link.' });
  }
});

app.get('/api/social-url/whatsapp', async (req, res) => {
  try {
    await connectMongo();
    const item = await socialUrlCollection.findOne({ platform: 'whatsapp' });
    return res.json(sanitizeWhatsAppForResponse(item) || { platform: 'whatsapp', phoneNumber: '', text: '' });
  } catch (error) {
    console.error('GET /api/social-url/whatsapp failed:', error);
    return res.status(500).json({ message: 'Unable to load WhatsApp configuration.' });
  }
});

app.post('/api/social-url/whatsapp', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const phoneNumber = String((req.body || {}).phoneNumber || '').replace(/[^0-9]/g, '');
    const text = String((req.body || {}).text || '').trim();
    if (phoneNumber.length < 8 || phoneNumber.length > 15) return res.status(422).json({ message: 'Enter a valid international WhatsApp number.' });
    if (!text) return res.status(422).json({ message: 'Default message text is required.' });
    const now = new Date().toISOString();
    const saved = await socialUrlCollection.findOneAndUpdate(
      { platform: 'whatsapp' },
      { $set: { platform: 'whatsapp', phoneNumber, text, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    return res.json(sanitizeWhatsAppForResponse(saved));
  } catch (error) {
    console.error('POST /api/social-url/whatsapp failed:', error);
    return res.status(500).json({ message: 'Unable to save WhatsApp configuration.' });
  }
});

// Event celebration CRUD
app.get('/api/events-celebration', async (req, res) => {
  try {
    await connectMongo();
    const schoolId = String(req.query.schoolId || 'default-school').trim() || 'default-school';
    const items = await eventCelebrationCollection
      .find({ schoolId })
      .sort({ eventDate: -1, createdAt: -1, _id: -1 })
      .toArray();
    return res.json(items.map(sanitizeEventCelebrationForResponse));
  } catch (error) {
    console.error('GET /api/events-celebration failed:', error);
    return res.status(500).json({ message: 'Unable to load events and celebrations.' });
  }
});

app.get('/api/events-celebration/:id', async (req, res) => {
  try {
    await connectMongo();
    const item = await eventCelebrationCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!item) return res.status(404).json({ message: 'Event or celebration not found.' });
    return res.json(sanitizeEventCelebrationForResponse(item));
  } catch (error) {
    console.error('GET /api/events-celebration/:id failed:', error);
    return res.status(404).json({ message: 'Event or celebration not found.' });
  }
});

app.post('/api/events-celebration', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    const heading = String(body.heading || '').trim();
    const subHeading = String(body.subHeading || '').trim();
    const content = String(body.content || '').trim();

    if (!heading || !subHeading || !content) {
      return res.status(422).json({ message: 'Heading, sub heading, and content are required.' });
    }

    const now = new Date().toISOString();
    const payload = {
      schoolId,
      heading,
      imageUrl: String(body.imageUrl || '').trim(),
      subHeading,
      content,
      eventDate: body.eventDate ? new Date(body.eventDate) : null,
      category: String(body.category || 'Event').trim() || 'Event',
      createdAt: now,
      updatedAt: now,
    };

    const result = await eventCelebrationCollection.insertOne(payload);
    const saved = await eventCelebrationCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeEventCelebrationForResponse(saved));
  } catch (error) {
    console.error('POST /api/events-celebration failed:', error);
    return res.status(500).json({ message: 'Unable to create the event.' });
  }
});

app.put('/api/events-celebration/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    const heading = String(body.heading || '').trim();
    const subHeading = String(body.subHeading || '').trim();
    const content = String(body.content || '').trim();

    if (!heading || !subHeading || !content) {
      return res.status(422).json({ message: 'Heading, sub heading, and content are required.' });
    }

    const payload = {
      schoolId,
      heading,
      imageUrl: String(body.imageUrl || '').trim(),
      subHeading,
      content,
      eventDate: body.eventDate ? new Date(body.eventDate) : null,
      category: String(body.category || 'Event').trim() || 'Event',
      updatedAt: new Date().toISOString(),
    };

    const result = await eventCelebrationCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: payload },
    );

    if (result.matchedCount === 0) return res.status(404).json({ message: 'Event not found.' });

    const updated = await eventCelebrationCollection.findOne({ _id: new ObjectId(req.params.id) });
    return res.json(sanitizeEventCelebrationForResponse(updated));
  } catch (error) {
    console.error('PUT /api/events-celebration/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update the event.' });
  }
});

app.delete('/api/events-celebration/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await eventCelebrationCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Event not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/events-celebration/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete the event.' });
  }
});

// Group-scoped class resources CRUD
app.get('/api/class-resources/:groupId', requireGroupAccess, async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const items = await classResourcesCollection
      .find({ groupId }, { projection: CLASS_RESOURCE_PROJECTION })
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
    return res.json(items.map(sanitizeClassResourceForResponse));
  } catch (error) {
    console.error('GET /api/class-resources/:groupId failed:', error);
    return res.status(500).json({ message: 'Unable to load class resources.' });
  }
});

app.post('/api/class-resources/:groupId', requireGroupAccess, requireTeacher, upload.single('file'), async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const title = String(req.body.title || '').trim();
    const description = String(req.body.description || '').trim();
    const resourceType = String(req.body.resourceType || '').trim();
    if (!groupId || !title || !req.file) {
      return res.status(422).json({ message: 'Group, title, and file are required.' });
    }

    const savedFile = await saveFileToGridFS(req.file);
    const now = new Date().toISOString();
    const payload = {
      groupId,
      title,
      description,
      resourceType,
      fileName: req.file.originalname,
      fileUrl: `${req.protocol}://${req.get('host')}/api/images/${savedFile.id}`,
      filePath: savedFile.filename,
      fileSize: req.file.size,
      mimeType: req.file.mimetype || 'application/octet-stream',
      createdBy: req.auth.userId || '',
      createdAt: now,
      updatedAt: now,
    };
    const result = await classResourcesCollection.insertOne(payload);
    const saved = await classResourcesCollection.findOne(
      { _id: result.insertedId },
      { projection: CLASS_RESOURCE_PROJECTION },
    );
    return res.status(201).json(sanitizeClassResourceForResponse(saved));
  } catch (error) {
    console.error('POST /api/class-resources/:groupId failed:', error);
    return res.status(500).json({ message: 'Unable to save class resource.' });
  }
});

app.put('/api/class-resources/:groupId/:id', requireGroupAccess, requireTeacher, async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const title = String(req.body.title || '').trim();
    const description = String(req.body.description || '').trim();
    const resourceType = String(req.body.resourceType || '').trim();
    const result = await classResourcesCollection.updateOne(
      { _id: new ObjectId(req.params.id), groupId },
      { $set: { title, description, resourceType, updatedAt: new Date().toISOString() } },
    );
    if (!result.matchedCount) return res.status(404).json({ message: 'Class resource not found.' });
    const saved = await classResourcesCollection.findOne(
      { _id: new ObjectId(req.params.id) },
      { projection: CLASS_RESOURCE_PROJECTION },
    );
    return res.json(sanitizeClassResourceForResponse(saved));
  } catch (error) {
    console.error('PUT /api/class-resources/:groupId/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update class resource.' });
  }
});

app.delete('/api/class-resources/:groupId/:id', requireGroupAccess, requireTeacher, async (req, res) => {
  try {
    await connectMongo();
    const result = await classResourcesCollection.deleteOne({
      _id: new ObjectId(req.params.id),
      groupId: (req.params.groupId || '').trim(),
    });
    if (!result.deletedCount) return res.status(404).json({ message: 'Class resource not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/class-resources/:groupId/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete class resource.' });
  }
});

// School resources CRUD
app.get('/api/school-resources', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const schoolId = String(req.query.schoolId || 'default-school').trim() || 'default-school';
    const items = await schoolResourcesCollection
      .find({ schoolId }, { projection: SCHOOL_RESOURCE_PROJECTION })
      .sort({ date: -1, createdAt: -1, _id: -1 })
      .toArray();
    return res.json(items.map(sanitizeSchoolResourceForResponse));
  } catch (error) {
    console.error('GET /api/school-resources failed:', error);
    return res.status(500).json({ message: 'Unable to load school resources.' });
  }
});

app.get('/api/school-resources/:id', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const item = await schoolResourcesCollection.findOne(
      { _id: new ObjectId(req.params.id) },
      { projection: SCHOOL_RESOURCE_PROJECTION },
    );
    if (!item) return res.status(404).json({ message: 'School resource not found.' });
    return res.json(sanitizeSchoolResourceForResponse(item));
  } catch (error) {
    console.error('GET /api/school-resources/:id failed:', error);
    return res.status(404).json({ message: 'School resource not found.' });
  }
});

app.post('/api/school-resources', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    const heading = String(body.heading || '').trim();
    const date = String(body.date || '').trim();
    const resourceName = String(body.resourceName || '').trim();

    if (!heading || !date || !resourceName) {
      return res.status(422).json({ message: 'Heading, date, and resource name are required.' });
    }

    const now = new Date().toISOString();
    const payload = {
      schoolId,
      heading,
      date,
      resourceName,
      imageUrl: String(body.imageUrl || '').trim(),
      createdAt: now,
      updatedAt: now,
    };

    const result = await schoolResourcesCollection.insertOne(payload);
    const saved = await schoolResourcesCollection.findOne(
      { _id: result.insertedId },
      { projection: SCHOOL_RESOURCE_PROJECTION },
    );
    return res.status(201).json(sanitizeSchoolResourceForResponse(saved));
  } catch (error) {
    console.error('POST /api/school-resources failed:', error);
    return res.status(500).json({ message: 'Unable to create the school resource.' });
  }
});

app.put('/api/school-resources/:id', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    const heading = String(body.heading || '').trim();
    const date = String(body.date || '').trim();
    const resourceName = String(body.resourceName || '').trim();

    if (!heading || !date || !resourceName) {
      return res.status(422).json({ message: 'Heading, date, and resource name are required.' });
    }

    const payload = {
      schoolId,
      heading,
      date,
      resourceName,
      imageUrl: String(body.imageUrl || '').trim(),
      updatedAt: new Date().toISOString(),
    };

    const result = await schoolResourcesCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: payload },
    );

    if (result.matchedCount === 0) return res.status(404).json({ message: 'School resource not found.' });
    const updated = await schoolResourcesCollection.findOne(
      { _id: new ObjectId(req.params.id) },
      { projection: SCHOOL_RESOURCE_PROJECTION },
    );
    return res.json(sanitizeSchoolResourceForResponse(updated));
  } catch (error) {
    console.error('PUT /api/school-resources/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update the school resource.' });
  }
});

app.delete('/api/school-resources/:id', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const result = await schoolResourcesCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'School resource not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/school-resources/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete the school resource.' });
  }
});

// Newsletter CRUD
app.get('/api/news-letter', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const schoolId = String(req.query.schoolId || 'default-school').trim() || 'default-school';
    const items = await newsLetterCollection
      .find({ schoolId })
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
    return res.json(items.map(sanitizeNewsLetterForResponse));
  } catch (error) {
    console.error('GET /api/news-letter failed:', error);
    return res.status(500).json({ message: 'Unable to load newsletters.' });
  }
});

app.get('/api/news-letter/:id', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const item = await newsLetterCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!item) return res.status(404).json({ message: 'Newsletter not found.' });
    return res.json(sanitizeNewsLetterForResponse(item));
  } catch (error) {
    console.error('GET /api/news-letter/:id failed:', error);
    return res.status(404).json({ message: 'Newsletter not found.' });
  }
});

app.post('/api/news-letter', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    const heading = String(body.heading || '').trim();
    const introduction = String(body.introduction || '').trim();
    const sections = Array.isArray(body.sections) ? body.sections.map((section) => ({
      subHeading: String((section && section.subHeading) || '').trim(),
      content: String((section && section.content) || '').trim(),
    })) : [];

    if (!heading || !introduction) {
      return res.status(422).json({ message: 'Heading and introduction are required.' });
    }

    const now = new Date().toISOString();
    const payload = {
      schoolId,
      heading,
      imageUrl: String(body.imageUrl || '').trim(),
      introduction,
      sections,
      createdAt: now,
      updatedAt: now,
    };

    const result = await newsLetterCollection.insertOne(payload);
    const saved = await newsLetterCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeNewsLetterForResponse(saved));
  } catch (error) {
    console.error('POST /api/news-letter failed:', error);
    return res.status(500).json({ message: 'Unable to create the newsletter.' });
  }
});

app.put('/api/news-letter/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const schoolId = String(body.schoolId || 'default-school').trim() || 'default-school';
    const heading = String(body.heading || '').trim();
    const introduction = String(body.introduction || '').trim();
    const sections = Array.isArray(body.sections) ? body.sections.map((section) => ({
      subHeading: String((section && section.subHeading) || '').trim(),
      content: String((section && section.content) || '').trim(),
    })) : [];

    if (!heading || !introduction) {
      return res.status(422).json({ message: 'Heading and introduction are required.' });
    }

    const payload = {
      schoolId,
      heading,
      imageUrl: String(body.imageUrl || '').trim(),
      introduction,
      sections,
      updatedAt: new Date().toISOString(),
    };

    const result = await newsLetterCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: payload },
    );

    if (result.matchedCount === 0) return res.status(404).json({ message: 'Newsletter not found.' });
    const updated = await newsLetterCollection.findOne({ _id: new ObjectId(req.params.id) });
    return res.json(sanitizeNewsLetterForResponse(updated));
  } catch (error) {
    console.error('PUT /api/news-letter/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update the newsletter.' });
  }
});

app.delete('/api/news-letter/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await newsLetterCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Newsletter not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/news-letter/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete the newsletter.' });
  }
});

app.get('/api/schoolnews', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    await connectMongo();
    const filter = String(req.query.published || '').toLowerCase() === 'true' ? { isPublished: true } : {};
    const items = await schoolNewsCollection
      .find(filter, { projection: SCHOOL_NEWS_RESPONSE_PROJECTION })
      .sort(SCHOOL_NEWS_SORT)
      .toArray();
    return res.json(items.map(sanitizeSchoolNewsForResponse));
  } catch (error) {
    console.error('GET /api/schoolnews failed:', error);
    return res.status(500).json({ message: 'Unable to load school news.' });
  }
});

app.get('/api/schoolnews/:id', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const item = await schoolNewsCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!item) return res.status(404).json({ message: 'School news not found.' });
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json(sanitizeSchoolNewsForResponse(item));
  } catch (error) {
    console.error('GET /api/schoolnews/:id failed:', error);
    return res.status(404).json({ message: 'School news not found.' });
  }
});

app.post('/api/schoolnews', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const news = String(body.news || '').trim();
    const rawDate = String(body.date || '').trim();
    const isPublished = body.isPublished === true;

    if (!title || !news || !rawDate) {
      return res.status(422).json({ message: 'Title, date, and news are required.' });
    }

    const date = new Date(rawDate);
    if (Number.isNaN(date.getTime())) {
      return res.status(422).json({ message: 'Please provide a valid date.' });
    }

    const now = new Date();
    const payload = {
      title,
      date,
      news,
      isPublished,
      createdAt: now,
      updatedAt: now,
    };

    const result = await schoolNewsCollection.insertOne(payload);
    const saved = { _id: result.insertedId, ...payload };
    return res.status(201).json(sanitizeSchoolNewsForResponse(saved));
  } catch (error) {
    console.error('POST /api/schoolnews failed:', error);
    return res.status(500).json({ message: 'Unable to create school news.' });
  }
});

app.put('/api/schoolnews/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const news = String(body.news || '').trim();
    const rawDate = String(body.date || '').trim();

    if (!title || !news || !rawDate) {
      return res.status(422).json({ message: 'Title, date, and news are required.' });
    }

    const date = new Date(rawDate);
    if (Number.isNaN(date.getTime())) {
      return res.status(422).json({ message: 'Please provide a valid date.' });
    }

    const payload = {
      title,
      date,
      news,
      updatedAt: new Date(),
    };

    const result = await schoolNewsCollection.findOneAndUpdate(
      { _id: new ObjectId(req.params.id) },
      { $set: payload },
      { returnDocument: 'after', includeResultMetadata: true },
    );

    const updated = result.value;
    if (!updated) return res.status(404).json({ message: 'School news not found.' });
    return res.json(sanitizeSchoolNewsForResponse(updated));
  } catch (error) {
    console.error('PUT /api/schoolnews/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update school news.' });
  }
});

app.patch('/api/schoolnews/:id/publish', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const isPublished = req.body && req.body.isPublished === true;
    const result = await schoolNewsCollection.findOneAndUpdate(
      { _id: new ObjectId(req.params.id) },
      { $set: { isPublished, updatedAt: new Date() } },
      { returnDocument: 'after', includeResultMetadata: true },
    );

    const updated = result.value;
    if (!updated) return res.status(404).json({ message: 'School news not found.' });
    return res.json(sanitizeSchoolNewsForResponse(updated));
  } catch (error) {
    console.error('PATCH /api/schoolnews/:id/publish failed:', error);
    return res.status(400).json({ message: 'Unable to update publish status.' });
  }
});

app.delete('/api/schoolnews/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await schoolNewsCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'School news not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/schoolnews/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete school news.' });
  }
});

// Announcement CRUD
app.get('/api/announcement', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const items = await announcementCollection
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
    return res.json(items.map(sanitizeAnnouncementForResponse));
  } catch (error) {
    console.error('GET /api/announcement failed:', error);
    return res.status(500).json({ message: 'Unable to load announcements.' });
  }
});

app.get('/api/announcement/:id', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const item = await announcementCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!item) return res.status(404).json({ message: 'Announcement not found.' });
    return res.json(sanitizeAnnouncementForResponse(item));
  } catch (error) {
    console.error('GET /api/announcement/:id failed:', error);
    return res.status(404).json({ message: 'Announcement not found.' });
  }
});

async function findMedicalEventStudent(studentId) {
  const normalizedId = String(studentId || '').trim();
  if (!normalizedId) return null;
  return studentInfoCollection.findOne({
    $or: [
      { studentId: normalizedId },
      { admissionNumber: normalizedId },
    ],
  });
}

async function medicalEventActor(auth) {
  const staff = await employeeInfoCollection.findOne({
    $or: [
      { employeeId: String(auth?.userId || '').trim() },
      { staffId: String(auth?.userId || '').trim() },
    ],
  });
  return {
    userId: String(auth?.userId || '').trim(),
    name: String(staff?.name || auth?.email || '').trim(),
  };
}

app.get('/api/medical-events', requireAdmin, async (_req, res) => {
  try {
    await connectMongo();
    const items = await medicalEventCollection
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
    return res.json({ success: true, data: items.map(sanitizeMedicalEventForResponse) });
  } catch (error) {
    console.error('GET /api/medical-events failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load medical events.' });
  }
});

app.get('/api/medical-events/:id', requireAdmin, async (req, res) => {
  try {
    const id = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;
    if (!id) return res.status(404).json({ success: false, message: 'Medical event not found.' });
    await connectMongo();
    const item = await medicalEventCollection.findOne({ _id: id });
    if (!item) return res.status(404).json({ success: false, message: 'Medical event not found.' });
    return res.json({ success: true, data: sanitizeMedicalEventForResponse(item) });
  } catch (error) {
    console.error('GET /api/medical-events/:id failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load medical event.' });
  }
});

app.post('/api/medical-events', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const observations = body.firstObservations || {};
    const student = await findMedicalEventStudent(body.studentId);
    if (!student) return res.status(404).json({ success: false, message: 'Student record not found.' });
    const actor = await medicalEventActor(req.auth);
    const payload = {
      studentId: String(student.studentId || student.admissionNumber || '').trim(),
      studentName: String(student.name || '').trim(),
      className: [student.className, student.section].filter(Boolean).join('-'),
      description: String(body.description || '').trim(),
      firstObservations: {
        symptomReported: String(observations.symptomReported || body.symptomReported || '').trim(),
        specialNeedsKnown: String(observations.specialNeedsKnown || body.specialNeedsKnown || '').trim(),
      },
      reportImage: String(body.reportImage || '').trim(),
      reportedBy: actor,
      lastModifiedBy: actor,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastModifiedAt: new Date(),
    };
    if (!payload.studentId || !payload.studentName || !payload.className || !payload.description || !payload.firstObservations.symptomReported || !String(payload.reportedBy.userId || payload.reportedBy.name || '').trim()) {
      return res.status(422).json({ success: false, message: 'Student, class, description, symptom, and reported by are required.' });
    }
    const result = await medicalEventCollection.insertOne(payload);
    const saved = await medicalEventCollection.findOne({ _id: result.insertedId });
    return res.status(201).json({ success: true, message: 'Medical event saved successfully', data: sanitizeMedicalEventForResponse(saved) });
  } catch (error) {
    console.error('POST /api/medical-events failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to save medical event.' });
  }
});

app.put('/api/medical-events/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const observations = body.firstObservations || {};
    const id = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;
    if (!id) return res.status(400).json({ success: false, message: 'Invalid medical event ID.' });
    const existing = await medicalEventCollection.findOne({ _id: id });
    if (!existing) return res.status(404).json({ success: false, message: 'Medical event not found.' });
    const student = await findMedicalEventStudent(body.studentId);
    if (!student) return res.status(404).json({ success: false, message: 'Student record not found.' });
    const actor = await medicalEventActor(req.auth);
    const payload = {
      studentId: String(student.studentId || student.admissionNumber || '').trim(),
      studentName: String(student.name || '').trim(),
      className: [student.className, student.section].filter(Boolean).join('-'),
      description: String(body.description || '').trim(),
      firstObservations: {
        symptomReported: String(observations.symptomReported || body.symptomReported || '').trim(),
        specialNeedsKnown: String(observations.specialNeedsKnown || body.specialNeedsKnown || '').trim(),
      },
      reportImage: String(body.reportImage || '').trim(),
      reportedBy: existing.reportedBy || actor,
      lastModifiedBy: actor,
      updatedAt: new Date(),
      lastModifiedAt: new Date(),
    };
    if (!payload.studentId || !payload.studentName || !payload.className || !payload.description || !payload.firstObservations.symptomReported || !String(payload.reportedBy.userId || payload.reportedBy.name || '').trim()) {
      return res.status(422).json({ success: false, message: 'Student, class, description, symptom, and reported by are required.' });
    }
    const result = await medicalEventCollection.updateOne({ _id: id }, { $set: payload });
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'Medical event not found.' });
    const updated = await medicalEventCollection.findOne({ _id: id });
    return res.json({ success: true, message: 'Medical event updated successfully', data: sanitizeMedicalEventForResponse(updated) });
  } catch (error) {
    console.error('PUT /api/medical-events/:id failed:', error);
    return res.status(400).json({ success: false, message: 'Unable to update medical event.' });
  }
});

app.delete('/api/medical-events/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await medicalEventCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ success: false, message: 'Medical event not found.' });
    return res.json({ success: true, message: 'Medical event deleted successfully' });
  } catch (error) {
    console.error('DELETE /api/medical-events/:id failed:', error);
    return res.status(400).json({ success: false, message: 'Unable to delete medical event.' });
  }
});

app.post('/api/announcement', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const subject = String(body.subject || '').trim();
    const fromName = String(body.from || body.fromName || '').trim();
    const to = Array.isArray(body.to) ? body.to.map((value) => String(value).trim()).filter(Boolean) : [];
    const createdOn = String(body.createdOn || '').trim();
    const content = String(body.content || '').trim();

    if (!subject || !fromName || !createdOn || !content || to.length === 0) {
      return res.status(422).json({ message: 'Subject, from, to, createdOn, and content are required.' });
    }

    const now = new Date().toISOString();
    const payload = {
      subject,
      from: fromName,
      to,
      createdOn,
      content,
      likes: [],
      comments: [],
      reminders: [],
      createdAt: now,
      updatedAt: now,
    };

    const result = await announcementCollection.insertOne(payload);
    const saved = await announcementCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeAnnouncementForResponse(saved));
  } catch (error) {
    console.error('POST /api/announcement failed:', error);
    return res.status(500).json({ message: 'Unable to create the announcement.' });
  }
});

app.put('/api/announcement/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const subject = String(body.subject || '').trim();
    const fromName = String(body.from || body.fromName || '').trim();
    const to = Array.isArray(body.to) ? body.to.map((value) => String(value).trim()).filter(Boolean) : [];
    const createdOn = String(body.createdOn || '').trim();
    const content = String(body.content || '').trim();

    if (!subject || !fromName || !createdOn || !content || to.length === 0) {
      return res.status(422).json({ message: 'Subject, from, to, createdOn, and content are required.' });
    }

    const payload = {
      subject,
      from: fromName,
      to,
      createdOn,
      content,
      updatedAt: new Date().toISOString(),
    };

    const result = await announcementCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: payload },
    );

    if (result.matchedCount === 0) return res.status(404).json({ message: 'Announcement not found.' });
    const updated = await announcementCollection.findOne({ _id: new ObjectId(req.params.id) });
    return res.json(sanitizeAnnouncementForResponse(updated));
  } catch (error) {
    console.error('PUT /api/announcement/:id failed:', error);
    return res.status(400).json({ message: 'Unable to update the announcement.' });
  }
});

app.delete('/api/announcement/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await announcementCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Announcement not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/announcement/:id failed:', error);
    return res.status(400).json({ message: 'Unable to delete the announcement.' });
  }
});

app.post('/api/announcement/:id/like', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const announcementId = req.params.id;
    const userId = String(req.auth.userId || '').trim();

    const item = await announcementCollection.findOne({ _id: new ObjectId(announcementId) });
    if (!item) return res.status(404).json({ message: 'Announcement not found.' });

    const likes = Array.isArray(item.likes) ? item.likes.map((value) => String(value)) : [];
    const alreadyLiked = likes.includes(userId);
    const nextLikes = alreadyLiked ? likes.filter((value) => value !== userId) : [...new Set([...likes, userId])];

    await announcementCollection.updateOne(
      { _id: new ObjectId(announcementId) },
      { $set: { likes: nextLikes, updatedAt: new Date().toISOString() } },
    );

    return res.json({ liked: !alreadyLiked, likeCount: nextLikes.length, likes: nextLikes });
  } catch (error) {
    console.error('POST /api/announcement/:id/like failed:', error);
    return res.status(500).json({ message: 'Unable to update like.' });
  }
});

app.post('/api/announcement/:id/comments', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const announcementId = req.params.id;
    const userId = String(req.auth.userId || '').trim();
    const userName = String(req.auth.email || req.auth.userId || '').trim();
    const text = String(req.body.text || req.body.comment || '').trim();

    if (!text) return res.status(422).json({ message: 'Comment text is required.' });

    const item = await announcementCollection.findOne({ _id: new ObjectId(announcementId) });
    if (!item) return res.status(404).json({ message: 'Announcement not found.' });

    const comments = Array.isArray(item.comments) ? item.comments : [];
    const nextComment = {
      id: new ObjectId().toString(),
      name: userName,
      text,
      createdAt: new Date().toISOString(),
    };

    comments.push(nextComment);
    await announcementCollection.updateOne(
      { _id: new ObjectId(announcementId) },
      { $set: { comments, updatedAt: new Date().toISOString() } },
    );

    return res.status(201).json({ id: nextComment.id, userName: nextComment.name, text: nextComment.text, createdAt: nextComment.createdAt });
  } catch (error) {
    console.error('POST /api/announcement/:id/comments failed:', error);
    return res.status(500).json({ message: 'Unable to add comment.' });
  }
});

app.post('/api/announcement/:id/remind', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    const announcementId = req.params.id;
    const userId = String(req.auth.userId || '').trim();

    const item = await announcementCollection.findOne({ _id: new ObjectId(announcementId) });
    if (!item) return res.status(404).json({ message: 'Announcement not found.' });

    const reminders = Array.isArray(item.reminders) ? item.reminders.map((value) => String(value)) : [];
    const nextReminders = reminders.includes(userId) ? reminders : [...new Set([...reminders, userId])];
    await announcementCollection.updateOne(
      { _id: new ObjectId(announcementId) },
      { $set: { reminders: nextReminders, updatedAt: new Date().toISOString() } },
    );

    return res.json({ reminded: true, reminders: nextReminders });
  } catch (error) {
    console.error('POST /api/announcement/:id/remind failed:', error);
    return res.status(500).json({ message: 'Unable to save reminder.' });
  }
});

// One-on-one meetings CRUD
function oneOnOneMeetingPayload(body) {
  const staffId = String(body.staffId || '').trim();
  const staffName = String(body.staffName || '').trim();
  const meetingTime = String(body.meetingTime || '').trim();
  const meetingInfo = String(body.meetingInfo || '').trim();
  const meetingUrl = String(body.meetingUrl || '').trim();
  const startDateTime = new Date(body.startDateTime);
  const endDateTime = new Date(body.endDateTime);
  if (!staffId || !staffName || !meetingTime || !meetingInfo) {
    return { error: 'Staff, meeting time, meeting info, start date/time, and end date/time are required.' };
  }
  if (Number.isNaN(startDateTime.getTime()) || Number.isNaN(endDateTime.getTime())) {
    return { error: 'Please provide valid meeting dates.' };
  }
  if (endDateTime <= startDateTime) return { error: 'End date/time must be later than start date/time.' };
  if (meetingUrl && !/^https?:\/\//i.test(meetingUrl)) return { error: 'Meeting URL must be a valid HTTP or HTTPS URL.' };
  return { values: { staffId, staffName, startDateTime, endDateTime, meetingTime, meetingInfo, meetingUrl } };
}

function meetingObjectId(id) {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

app.get('/api/one-on-one-meetings', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const meetings = await oneOnOneMeetingsCollection.find({}).sort({ startDateTime: -1, _id: -1 }).toArray();
    return res.json(meetings.map(sanitizeOneOnOneMeetingForResponse));
  } catch (error) {
    console.error('GET /api/one-on-one-meetings failed:', error);
    return res.status(500).json({ message: 'Unable to load meetings.' });
  }
});

app.get('/api/one-on-one-meetings/my-meetings', requireRecipientRole(['staff', 'teacher']), async (req, res) => {
  try {
    await connectMongo();
    const staffId = String(req.auth.userId || '').trim();
    const meetings = await oneOnOneMeetingsCollection
      .find({ staffId })
      .sort({ startDateTime: -1, _id: -1 })
      .toArray();
    return res.json({ data: meetings.map(sanitizeOneOnOneMeetingForResponse) });
  } catch (error) {
    console.error('GET /api/one-on-one-meetings/my-meetings failed:', error);
    return res.status(500).json({ message: 'Unable to load your meeting information.' });
  }
});

app.get('/api/one-on-one-meetings/staff/:staffId', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const staffId = String(req.params.staffId || '').trim();
    if (!staffId) return res.status(400).json({ message: 'Staff ID is required.' });
    if (req.auth.role !== 'admin' &&
        staffId !== await employeeIdForAuthenticatedStaff(req.auth)) {
      return res.status(403).json({ message: 'You may only view your own meeting history.' });
    }
    const meetings = await oneOnOneMeetingsCollection.find({ staffId }).sort({ startDateTime: -1, _id: -1 }).toArray();
    return res.json({ data: meetings.map(sanitizeOneOnOneMeetingForResponse) });
  } catch (error) {
    console.error('GET /api/one-on-one-meetings/staff/:staffId failed:', error);
    return res.status(500).json({ message: 'Unable to load staff meeting history.' });
  }
});

app.get('/api/one-on-one-meetings/:id', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    const id = meetingObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid meeting ID.' });
    await connectMongo();
    const meeting = await oneOnOneMeetingsCollection.findOne({ _id: id });
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (req.auth.role !== 'admin' &&
        String(meeting.staffId || '') !== await employeeIdForAuthenticatedStaff(req.auth)) {
      return res.status(403).json({ message: 'You may only access your own meetings.' });
    }
    return res.json(sanitizeOneOnOneMeetingForResponse(meeting));
  } catch (error) {
    console.error('GET /api/one-on-one-meetings/:id failed:', error);
    return res.status(500).json({ message: 'Unable to load the meeting.' });
  }
});

app.post('/api/one-on-one-meetings', requireAdmin, async (req, res) => {
  try {
    const { values, error } = oneOnOneMeetingPayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const staff = await employeeInfoCollection.findOne({ employeeId: values.staffId });
    if (!staff) return res.status(422).json({ message: 'The selected staff member no longer exists.' });
    const now = new Date();
    const result = await oneOnOneMeetingsCollection.insertOne({ ...values, staffName: staff.name, createdAt: now, updatedAt: now });
    return res.status(201).json(sanitizeOneOnOneMeetingForResponse(await oneOnOneMeetingsCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST /api/one-on-one-meetings failed:', error);
    return res.status(500).json({ message: 'Unable to create the meeting.' });
  }
});

app.put('/api/one-on-one-meetings/:id', requireAdmin, async (req, res) => {
  try {
    const id = meetingObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid meeting ID.' });
    const { values, error } = oneOnOneMeetingPayload(req.body || {});
    if (error) return res.status(422).json({ message: error });
    await connectMongo();
    const staff = await employeeInfoCollection.findOne({ employeeId: values.staffId });
    if (!staff) return res.status(422).json({ message: 'The selected staff member no longer exists.' });
    const result = await oneOnOneMeetingsCollection.updateOne({ _id: id }, { $set: { ...values, staffName: staff.name, updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Meeting not found.' });
    return res.json(sanitizeOneOnOneMeetingForResponse(await oneOnOneMeetingsCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PUT /api/one-on-one-meetings/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update the meeting.' });
  }
});

app.delete('/api/one-on-one-meetings/:id', requireAdmin, async (req, res) => {
  try {
    const id = meetingObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid meeting ID.' });
    await connectMongo();
    const result = await oneOnOneMeetingsCollection.deleteOne({ _id: id });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Meeting not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/one-on-one-meetings/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete the meeting.' });
  }
});

function sanitizeStaffRequestForResponse(doc) {
  if (!doc) return null;
  return {
    id: doc._id ? doc._id.toString() : doc.id || '',
    username: doc.username || doc.staffId || '',
    staffId: doc.staffId || doc.username || '',
    staffName: doc.staffName || doc.username || '',
    leaveType: doc.leaveType || '',
    startDate: doc.startDate || null,
    endDate: doc.endDate || null,
    reason: doc.reason || '',
    notes: doc.notes || '',
    status: doc.status || 'Pending',
    createdAt: doc.createdAt || null,
  };
}

app.post('/api/staff-request', requireRecipientRole('staff'), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const leaveType = String(body.leaveType || '').trim();
    const startDate = String(body.startDate || '').trim();
    const endDate = String(body.endDate || '').trim();
    const reason = String(body.reason || '').trim();
    const username = String(req.auth.userId || '').trim();
    if (!username || !leaveType || !startDate || !endDate || !reason) {
      return res.status(422).json({ message: 'Username, leave type, dates, and reason are required.' });
    }
    const start = new Date(startDate);
    const end = new Date(endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
      return res.status(422).json({ message: 'Please provide valid leave dates.' });
    }
    const now = new Date().toISOString();
    const document = {
      username,
      staffId: username,
      staffName: username,
      leaveType,
      startDate,
      endDate,
      reason,
      notes: String(body.notes || '').trim(),
      status: 'Pending',
      createdAt: now,
      updatedAt: now,
    };
    const result = await staffRequestCollection.insertOne(document);
    return res.status(201).json({ success: true, message: 'Leave request sent successfully', data: sanitizeStaffRequestForResponse(await staffRequestCollection.findOne({ _id: result.insertedId })) });
  } catch (error) {
    console.error('POST /api/staff-request failed:', error);
    return res.status(500).json({ success: false, message: 'Failed to send leave request.' });
  }
});

app.get('/api/staff-request', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const items = await staffRequestCollection.find({}).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json({ success: true, data: items.map(sanitizeStaffRequestForResponse) });
  } catch (error) {
    console.error('GET /api/staff-request failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load staff leave requests.' });
  }
});

app.patch('/api/staff-request/:id/status', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const status = String(req.body?.status || '').trim();
    if (!['Approved', 'Rejected'].includes(status)) return res.status(422).json({ message: 'Status must be Approved or Rejected.' });
    const result = await staffRequestCollection.updateOne(
      { _id: new ObjectId(req.params.id), status: 'Pending' },
      { $set: { status, updatedAt: new Date().toISOString(), decidedBy: req.auth.userId, decisionReason: String(req.body?.reason || '').trim() } },
    );
    if (!result.matchedCount) return res.status(404).json({ message: 'Pending leave request not found.' });
    return res.json({ success: true, data: sanitizeStaffRequestForResponse(await staffRequestCollection.findOne({ _id: new ObjectId(req.params.id) })) });
  } catch (error) {
    console.error('PATCH /api/staff-request/:id/status failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to update leave request.' });
  }
});

// Staff information CRUD
app.post('/api/emp-leave', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const staffId = req.auth.role === 'admin'
      ? String(body.staffId || '').trim()
      : await employeeIdForAuthenticatedStaff(req.auth);
    if (!staffId) return res.status(403).json({ message: 'Staff profile not found.' });
    const required = ['leaveType', 'applicableYear', 'startDate', 'endDate', 'reason'];
    const missing = required.find((key) => !String(body[key] || '').trim());
    if (missing) return res.status(422).json({ message: `${missing} is required.` });
    const staff = await employeeInfoCollection.findOne({ employeeId: staffId });
    if (!staff) return res.status(404).json({ message: 'Staff profile not found.' });
    const startDate = new Date(body.startDate);
    const endDate = new Date(body.endDate);
    const effectiveDays = Number(body.effectiveDays);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate < startDate || !Number.isFinite(effectiveDays) || effectiveDays <= 0) {
      return res.status(422).json({ message: 'Please provide valid leave dates and effective days.' });
    }
    const now = new Date();
    const document = {
      staffId,
      staffName: String(staff.name || ''),
      leaveType: String(body.leaveType).trim(),
      applicableYear: Number(body.applicableYear),
      startDate,
      endDate,
      beginHalfDay: body.beginHalfDay === true,
      endHalfDay: body.endHalfDay === true,
      effectiveDays,
      reason: String(body.reason).trim(),
      status: 'Pending',
      createdAt: now,
      updatedAt: now,
    };
    const result = await staffLeaveCollection.insertOne(document);
    return res.status(201).json({ success: true, message: 'Leave request submitted successfully', data: sanitizeStaffLeaveForResponse(await staffLeaveCollection.findOne({ _id: result.insertedId })) });
  } catch (error) {
    console.error('POST /api/emp-leave failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to submit leave request.' });
  }
});

app.get('/api/emp-leave/:staffId/entitlements', requireOwnStaffIdOrAdmin('staffId'), async (req, res) => {
  try {
    await connectMongo();
    const year = Number(req.query.year);
    const filter = { staffId: String(req.params.staffId) };
    if (Number.isFinite(year) && year > 0) filter.year = year;
    const items = await staffLeaveEntitlementsCollection.find(filter).sort({ year: -1, leaveType: 1 }).toArray();
    return res.json({ success: true, data: items.map(sanitizeStaffLeaveEntitlementForResponse) });
  } catch (error) {
    console.error('GET staff leave entitlements failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load leave entitlements.' });
  }
});

app.get('/api/emp-leave/employee/:staffId', requireOwnStaffIdOrAdmin('staffId'), async (req, res) => {
  try {
    await connectMongo();
    const items = await staffLeaveCollection.find({ staffId: String(req.params.staffId) }).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json({ success: true, data: items.map(sanitizeStaffLeaveForResponse) });
  } catch (error) {
    console.error('GET /api/emp-leave/employee/:staffId failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load leave requests.' });
  }
});

app.post('/api/emp-leave/adjust', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const staffId = String(body.staffId || '').trim();
    const leaveType = String(body.leaveType || '').trim();
    const year = Number(body.year);
    const days = Number(body.days);
    if (!staffId || !leaveType || !Number.isFinite(year) || !Number.isFinite(days) || days <= 0) return res.status(422).json({ message: 'Staff, leave type, year, and positive days are required.' });
    const updated = await staffLeaveEntitlementsCollection.findOneAndUpdate(
      { staffId, leaveType, year },
      { $inc: { adjustment: days }, $set: { updatedAt: new Date() }, $setOnInsert: { totalLeaves: 0, leaveTaken: 0 } },
      { upsert: true, returnDocument: 'after' },
    );
    return res.json({ success: true, message: 'Leave adjusted successfully', data: sanitizeStaffLeaveEntitlementForResponse(updated) });
  } catch (error) {
    console.error('POST /api/staff-leave/adjust failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to adjust leave.' });
  }
});

app.put('/api/emp-leave/:id/cancel', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const id = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;
    if (!id) return res.status(404).json({ message: 'Pending leave request not found.' });
    const leave = await staffLeaveCollection.findOne({ _id: id, status: 'Pending' });
    if (!leave) return res.status(404).json({ message: 'Pending leave request not found.' });
    if (req.auth.role !== 'admin' &&
        String(leave.staffId || '') !== await employeeIdForAuthenticatedStaff(req.auth)) {
      return res.status(403).json({ message: 'You may only cancel your own leave request.' });
    }
    const result = await staffLeaveCollection.updateOne({ _id: id, status: 'Pending' }, { $set: { status: 'Cancelled', updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Pending leave request not found.' });
    return res.json({ success: true, message: 'Leave request cancelled successfully' });
  } catch (error) {
    console.error('PUT /api/staff-leave/:id/cancel failed:', error);
    return res.status(400).json({ message: 'Unable to cancel leave request.' });
  }
});

app.get('/api/emp-leave', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const items = await staffLeaveCollection.find({}).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json({ success: true, data: items.map(sanitizeStaffLeaveForResponse) });
  } catch (error) {
    console.error('GET /api/emp-leave failed:', error);
    return res.status(500).json({ success: false, message: 'Unable to load leave requests.' });
  }
});

app.get('/api/emp-leave/history', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const items = await staffLeaveCollection.find({ status: { $in: ['Approved', 'Rejected'] } }).sort({ updatedAt: -1, _id: -1 }).toArray();
    return res.json({ success: true, data: items.map(sanitizeStaffLeaveForResponse) });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Unable to load leave history.' });
  }
});

app.put('/api/emp-leave/:id/approve', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await staffLeaveCollection.updateOne({ _id: new ObjectId(req.params.id), status: 'Pending' }, { $set: { status: 'Approved', approvedBy: req.auth.userId, approvedOn: new Date(), updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'Pending leave request not found.' });
    return res.json({ success: true, message: 'Leave approved successfully', data: sanitizeStaffLeaveForResponse(await staffLeaveCollection.findOne({ _id: new ObjectId(req.params.id) })) });
  } catch (error) { return res.status(400).json({ success: false, message: 'Unable to approve leave request.' }); }
});

app.put('/api/emp-leave/:id/reject', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await staffLeaveCollection.updateOne({ _id: new ObjectId(req.params.id), status: 'Pending' }, { $set: { status: 'Rejected', rejectedBy: req.auth.userId, rejectedOn: new Date(), rejectionReason: String(req.body?.reason || '').trim(), updatedAt: new Date() } });
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'Pending leave request not found.' });
    return res.json({ success: true, message: 'Leave rejected successfully', data: sanitizeStaffLeaveForResponse(await staffLeaveCollection.findOne({ _id: new ObjectId(req.params.id) })) });
  } catch (error) { return res.status(400).json({ success: false, message: 'Unable to reject leave request.' }); }
});

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function staffResourcePayload(body) {
  return {
    staffId: String(body.staffId || '').trim(),
    description: String(body.description || '').trim(),
    link: String(body.link || '').trim(),
    slipReportImageUrl: String(body.slipReportImageUrl || '').trim(),
  };
}

async function findStaffResourceStaff(staffId) {
  const normalizedId = String(staffId || '').trim();
  if (!normalizedId) return null;
  return employeeInfoCollection.findOne({
    $or: [{ employeeId: normalizedId }, { staffId: normalizedId }],
  });
}

app.get('/api/staff-resources/my-resources', requireRecipientRole(['staff', 'teacher']), async (req, res) => {
  try {
    await connectMongo();
    const staffId = String(req.auth.userId || '').trim();
    const resources = await staffResourcesCollection.find({ staffId }).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json(resources.map(sanitizeStaffResourceForResponse));
  } catch (error) {
    console.error('GET /api/staff-resources/my-resources failed:', error);
    return res.status(500).json({ message: 'Unable to load your staff resources.' });
  }
});

app.get('/api/staff-resources', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const filter = String(req.query.staffId || '').trim();
    const resources = await staffResourcesCollection.find(filter ? { staffId: filter } : {}).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json(resources.map(sanitizeStaffResourceForResponse));
  } catch (error) {
    console.error('GET /api/staff-resources failed:', error);
    return res.status(500).json({ message: 'Unable to load staff resources.' });
  }
});

app.get('/api/staff-resources/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    if (!ObjectId.isValid(req.params.id)) return res.status(404).json({ message: 'Staff resource not found.' });
    const resource = await staffResourcesCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!resource) return res.status(404).json({ message: 'Staff resource not found.' });
    return res.json(sanitizeStaffResourceForResponse(resource));
  } catch (error) {
    return res.status(404).json({ message: 'Staff resource not found.' });
  }
});

app.post('/api/staff-resources', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const payload = staffResourcePayload(req.body || {});
    if (!payload.staffId) return res.status(422).json({ message: 'Staff name is required.' });
    if (!payload.description) return res.status(422).json({ message: 'Description is required.' });
    if (payload.link && !isHttpUrl(payload.link)) return res.status(422).json({ message: 'Enter a valid resource URL.' });
    const staff = await findStaffResourceStaff(payload.staffId);
    if (!staff) return res.status(422).json({ message: 'Selected staff member was not found.' });
    const now = new Date().toISOString();
    const document = { ...payload, staffId: staff.employeeId || payload.staffId, staffName: staff.name || '', createdAt: now, updatedAt: now };
    const result = await staffResourcesCollection.insertOne(document);
    return res.status(201).json(sanitizeStaffResourceForResponse(await staffResourcesCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST /api/staff-resources failed:', error);
    return res.status(500).json({ message: 'Unable to save staff resource.' });
  }
});

app.put('/api/staff-resources/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    if (!ObjectId.isValid(req.params.id)) return res.status(404).json({ message: 'Staff resource not found.' });
    const payload = staffResourcePayload(req.body || {});
    if (!payload.staffId) return res.status(422).json({ message: 'Staff name is required.' });
    if (!payload.description) return res.status(422).json({ message: 'Description is required.' });
    if (payload.link && !isHttpUrl(payload.link)) return res.status(422).json({ message: 'Enter a valid resource URL.' });
    const staff = await findStaffResourceStaff(payload.staffId);
    if (!staff) return res.status(422).json({ message: 'Selected staff member was not found.' });
    const updates = { ...payload, staffId: staff.employeeId || payload.staffId, staffName: staff.name || '', updatedAt: new Date().toISOString() };
    const result = await staffResourcesCollection.updateOne({ _id: new ObjectId(req.params.id) }, { $set: updates });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Staff resource not found.' });
    return res.json(sanitizeStaffResourceForResponse(await staffResourcesCollection.findOne({ _id: new ObjectId(req.params.id) })));
  } catch (error) {
    console.error('PUT /api/staff-resources/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update staff resource.' });
  }
});

app.delete('/api/staff-resources/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    if (!ObjectId.isValid(req.params.id)) return res.status(404).json({ message: 'Staff resource not found.' });
    const result = await staffResourcesCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Staff resource not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/staff-resources/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete staff resource.' });
  }
});

function staffAccessResponse(staff, access) {
  return {
    staff: sanitizeStaffForResponse(staff),
    staffId: access?.staffId || staff.employeeId || staff._id?.toString() || '',
    staffName: access?.staffName || staff.name || '',
    accessGroups: Array.isArray(access?.accessGroups) ? access.accessGroups : [],
    groupIds: Array.isArray(access?.groupIds) ? access.groupIds : [],
    classTeacherIds: Array.isArray(access?.classTeacherIds)
      ? access.classTeacherIds
      : [],
    updatedAt: access?.updatedAt || null,
    updatedBy: access?.updatedBy || null,
  };
}

async function findStaffForAccess(staffId, options) {
  const value = String(staffId || '').trim();
  if (!value) return null;
  const filters = [{ employeeId: value }, { id: value }];
  if (ObjectId.isValid(value)) filters.push({ _id: new ObjectId(value) });
  const selector = { $or: filters };
  return options
    ? employeeInfoCollection.findOne(selector, options)
    : employeeInfoCollection.findOne(selector);
}

app.get('/api/stf-access', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const staff = await employeeInfoCollection.find({}).sort({ name: 1, _id: 1 }).toArray();
    const access = await staffAccessCollection.find({}).toArray();
    const byStaffId = new Map(access.map((item) => [String(item.staffId || ''), item]));
    return res.json({
      data: staff.map((item) => staffAccessResponse(
        item,
        byStaffId.get(String(item.employeeId || item._id || '')),
      )),
    });
  } catch (error) {
    console.error('GET /api/stf-access failed:', error);
    return res.status(500).json({ message: 'Unable to load staff access.' });
  }
});

app.get('/api/stf-access/me', requireRecipientRole(['staff', 'teacher']), async (req, res) => {
  try {
    await connectMongo();
    const staff = await findStaffForAccess(req.auth.userId);
    if (!staff) return res.status(404).json({ message: 'Staff member not found.' });
    const staffId = staff.employeeId || staff._id.toString();
    const access = await staffAccessCollection.findOne({ staffId });
    return res.json(staffAccessResponse(staff, access));
  } catch (error) {
    console.error('GET /api/stf-access/me failed:', error);
    return res.status(500).json({ message: 'Unable to load staff access.' });
  }
});

app.get('/api/stf-access/:staffId', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const staff = await findStaffForAccess(req.params.staffId);
    if (!staff) return res.status(404).json({ message: 'Staff member not found.' });
    const staffId = staff.employeeId || staff._id.toString();
    const access = await staffAccessCollection.findOne({ staffId });
    return res.json(staffAccessResponse(staff, access));
  } catch (error) {
    console.error('GET /api/stf-access/:staffId failed:', error);
    return res.status(500).json({ message: 'Unable to load staff access.' });
  }
});

app.put('/api/stf-access/:staffId', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const staff = await findStaffForAccess(req.params.staffId);
    if (!staff) return res.status(404).json({ message: 'Staff member not found.' });
    if (!Array.isArray(req.body?.accessGroups)) {
      return res.status(422).json({ message: 'accessGroups must be an array.' });
    }
    if (!Array.isArray(req.body?.groupIds)) {
      return res.status(422).json({ message: 'groupIds must be an array.' });
    }
    if (!Array.isArray(req.body?.classTeacherIds)) {
      return res.status(422).json({ message: 'classTeacherIds must be an array.' });
    }
    const allowedGroups = new Set([
      'dashboard', 'students', 'staff', 'attendance', 'leave-requests',
      'calendar', 'messages', 'news', 'reports', 'student-records',
      'staff-resources', 'other-options',
    ]);
    const accessGroups = [...new Set(req.body.accessGroups.map((value) => String(value).trim()))]
      .filter((value) => allowedGroups.has(value));
    const groupIds = [...new Set(req.body.groupIds.map((value) => String(value).trim()))]
      .filter((value) => value.length > 0);
    const classTeacherIds = [...new Set(req.body.classTeacherIds.map((value) => String(value).trim()))]
      .filter((value) => value.length > 0);
    const staffId = staff.employeeId || staff._id.toString();
    const now = new Date().toISOString();
    await staffAccessCollection.updateOne(
      { staffId },
      {
        $set: {
          staffId,
          staffName: staff.name || '',
          accessGroups,
          groupIds,
          classTeacherIds,
          updatedAt: now,
          updatedBy: String(req.auth.userId || ''),
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    return res.json(staffAccessResponse(
      staff,
      await staffAccessCollection.findOne({ staffId }),
    ));
  } catch (error) {
    console.error('PUT /api/stf-access/:staffId failed:', error);
    return res.status(500).json({ message: 'Unable to save staff access.' });
  }
});

app.get('/api/staff', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const staff = await employeeInfoCollection.find({}).sort({ createdAt: -1, _id: -1 }).toArray();
    return res.json(staff.map(sanitizeStaffForResponse));
  } catch (error) {
    console.error('GET /api/staff failed:', error);
    return res.status(500).json({ message: 'Unable to load staff information.' });
  }
});

app.get('/api/staff/profile', requireRecipientRole(['staff', 'teacher']), async (req, res) => {
  try {
    await connectMongo();
    const staff = await employeeInfoCollection.findOne({
      $or: [
        { employeeId: String(req.auth.userId || '').trim() },
        { staffId: String(req.auth.userId || '').trim() },
      ],
    });
    if (!staff) return res.status(404).json({ message: 'Staff profile not found.' });
    return res.json(sanitizeStaffForResponse(staff));
  } catch (error) {
    console.error('GET /api/staff/profile failed:', error);
    return res.status(500).json({ message: 'Unable to load the staff profile.' });
  }
});

app.get('/api/staff/:id', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    const staff = await employeeInfoCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!staff) return res.status(404).json({ message: 'Staff member not found.' });
    if (req.auth.role !== 'admin' &&
        String(staff.employeeId || staff.staffId || '') !== req.auth.userId) {
      return res.status(403).json({ message: 'You may only access your own staff profile.' });
    }
    return res.json(sanitizeStaffForResponse(staff));
  } catch (error) {
    console.error('GET /api/staff/:id failed:', error);
    return res.status(404).json({ message: 'Staff member not found.' });
  }
});

app.post('/api/staff', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const required = ['name', 'designation', 'employeeCategory', 'employeeId', 'teaches', 'role'];
    const missing = required.find((field) => !String(body[field] || '').trim());
    if (missing) return res.status(422).json({ message: `${missing} is required.` });
    const employeeId = String(body.employeeId).trim();
    const staffUser = await findCredentialByUserId(employeeId, 'staff');
    if (!staffUser) return res.status(422).json({ message: 'Employee ID must belong to a staff user.' });
    const existingStaff = await employeeInfoCollection.findOne({ employeeId });
    if (existingStaff) return res.status(409).json({ message: 'This Employee ID is already assigned.' });

    const now = new Date().toISOString();
    const document = {
      name: String(body.name).trim(),
      designation: String(body.designation).trim(),
      employeeCategory: String(body.employeeCategory).trim(),
      employeeId,
      teaches: String(body.teaches).trim(),
      about: String(body.about || '').trim(),
      hobbiesAndInterest: String(body.hobbiesAndInterest || '').trim(),
      role: String(body.role).trim(),
      imageUrl: String(body.imageUrl || '').trim(),
      mobileNo: String(body.mobileNo || '').trim(),
      shareableContactNo: String(body.shareableContactNo || '').trim(),
      mailId: String(body.mailId || '').trim(),
      address: String(body.address || '').trim(),
      briefIntroduction: String(body.briefIntroduction || '').trim(),
      sports: String(body.sports || '').trim(),
      sportsTrainingDetails: String(body.sportsTrainingDetails || '').trim(),
      sportsTeamClub: String(body.sportsTeamClub || '').trim(),
      achievements: String(body.achievements || '').trim(),
      extraCurricularActivities: String(body.extraCurricularActivities || '').trim(),
      extraCurricularTeamClub: String(body.extraCurricularTeamClub || '').trim(),
      professionalBodyAssociation: String(body.professionalBodyAssociation || '').trim(),
      whatYouDo: String(body.whatYouDo || '').trim(),
      createdAt: now,
      updatedAt: now,
    };
    const result = await employeeInfoCollection.insertOne(document);
    return res.status(201).json(sanitizeStaffForResponse(await employeeInfoCollection.findOne({ _id: result.insertedId })));
  } catch (error) {
    console.error('POST /api/staff failed:', error);
    return res.status(500).json({ message: 'Unable to save staff information.' });
  }
});

app.put('/api/staff/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const id = new ObjectId(req.params.id);
    const body = req.body || {};
    const required = ['name', 'designation', 'employeeCategory', 'employeeId', 'teaches', 'role'];
    const missing = required.find((field) => !String(body[field] || '').trim());
    if (missing) return res.status(422).json({ message: `${missing} is required.` });
    const employeeId = String(body.employeeId).trim();
    const staffUser = await findCredentialByUserId(employeeId, 'staff');
    if (!staffUser) return res.status(422).json({ message: 'Employee ID must belong to a staff user.' });
    const existingStaff = await employeeInfoCollection.findOne({ employeeId, _id: { $ne: id } });
    if (existingStaff) return res.status(409).json({ message: 'This Employee ID is already assigned.' });
    const updates = {
      name: String(body.name).trim(),
      designation: String(body.designation).trim(),
      employeeCategory: String(body.employeeCategory).trim(),
      employeeId,
      teaches: String(body.teaches).trim(),
      about: String(body.about || '').trim(),
      hobbiesAndInterest: String(body.hobbiesAndInterest || '').trim(),
      role: String(body.role).trim(),
      imageUrl: String(body.imageUrl || '').trim(),
      mobileNo: String(body.mobileNo || '').trim(),
      shareableContactNo: String(body.shareableContactNo || '').trim(),
      mailId: String(body.mailId || '').trim(),
      address: String(body.address || '').trim(),
      briefIntroduction: String(body.briefIntroduction || '').trim(),
      sports: String(body.sports || '').trim(),
      sportsTrainingDetails: String(body.sportsTrainingDetails || '').trim(),
      sportsTeamClub: String(body.sportsTeamClub || '').trim(),
      achievements: String(body.achievements || '').trim(),
      extraCurricularActivities: String(body.extraCurricularActivities || '').trim(),
      extraCurricularTeamClub: String(body.extraCurricularTeamClub || '').trim(),
      professionalBodyAssociation: String(body.professionalBodyAssociation || '').trim(),
      whatYouDo: String(body.whatYouDo || '').trim(),
      updatedAt: new Date().toISOString(),
    };
    const result = await employeeInfoCollection.updateOne({ _id: id }, { $set: updates });
    if (result.matchedCount === 0) return res.status(404).json({ message: 'Staff member not found.' });
    return res.json(sanitizeStaffForResponse(await employeeInfoCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PUT /api/staff/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update staff information.' });
  }
});

app.delete('/api/staff/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await employeeInfoCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Staff member not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/staff/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete staff information.' });
  }
});

app.get('/api/students', requireRecipientRole(['admin', 'staff']), async (req, res) => {
  try {
    await connectMongo();
    let students = await studentInfoCollection.find({}, { projection: STUDENT_LIST_PROJECTION }).sort({ createdAt: -1, _id: -1 }).toArray();
    if (req.auth.role === 'staff') {
      const allowedStudentIds = await staffAssignedStudentIds(req.auth);
      students = students.filter((student) => studentIsInAssignedGroups(student, allowedStudentIds));
    }
    return res.json(students.map(sanitizeStudentForResponse));
  } catch (error) {
    console.error('GET /api/students failed:', error);
    return res.status(500).json({ message: 'Unable to load student information.' });
  }
});

app.get('/api/students/profile', requireRecipientRole('student'), async (req, res) => {
  try {
    await connectMongo();
    const userId = String(req.auth.userId || '').trim();
    const student = await studentInfoCollection.findOne({
      $or: [{ studentId: userId }, { admissionNumber: userId }],
    });
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });
    return res.json(sanitizeStudentForResponse(student));
  } catch (error) {
    console.error('GET /api/students/profile failed:', error);
    return res.status(500).json({ message: 'Unable to load the student profile.' });
  }
});

app.get('/api/students/next-id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const studentId = await generateNextStudentId();
    return res.json({ studentId });
  } catch (error) {
    console.error('GET /api/students/next-id failed:', error);
    return res.status(500).json({ message: 'Unable to generate student ID.' });
  }
});

app.get('/api/students/:id', requireRecipientRole(['admin', 'staff', 'student']), async (req, res) => {
  try {
    await connectMongo();
    if (!ObjectId.isValid(req.params.id)) return res.status(404).json({ message: 'Student not found.' });
    const student = await studentInfoCollection.findOne({ _id: new ObjectId(req.params.id) });
    if (!student) return res.status(404).json({ message: 'Student not found.' });
    if (req.auth.role === 'student' && !isStudentRecordOwner(req.auth, student)) {
      return res.status(403).json({ message: 'You may only access your own student record.' });
    }
    if (req.auth.role === 'staff') {
      const allowedStudentIds = await staffAssignedStudentIds(req.auth);
      if (!studentIsInAssignedGroups(student, allowedStudentIds)) {
        return res.status(403).json({ message: 'You may only access students in your assigned groups.' });
      }
    }
    return res.json(sanitizeStudentForResponse(student));
  } catch (error) {
    console.error('GET /api/students/:id failed:', error);
    return res.status(404).json({ message: 'Student not found.' });
  }
});

app.post('/api/students', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const body = req.body || {};
    const required = ['name', 'className', 'studentId'];
    const missing = required.find((field) => !String(body[field] || '').trim());
    if (missing) return res.status(422).json({ message: `${missing} is required.` });

    const studentId = String(body.studentId).trim();
    const existing = await studentInfoCollection.findOne({
      studentId: { $regex: `^${escapeRegex(studentId)}$`, $options: 'i' }
    });
    if (existing) return res.status(409).json({ message: 'This student ID is already assigned.' });

    const now = new Date().toISOString();
    const document = {
      name: String(body.name || '').trim(),
      className: String(body.className || '').trim(),
      section: String(body.section || '').trim(),
      studentId,
      admissionNumber: String(body.admissionNumber || '').trim(),
      parentName: String(body.parentName || '').trim(),
      mobileNumber: String(body.mobileNumber || '').trim(),
      address: String(body.address || '').trim(),
      about: String(body.about || '').trim(),
      hobbies: String(body.hobbies || '').trim(),
    specialNeeds: String(body.specialNeeds || body.special_needs || '').trim(),
      updatedAt: now,
    };

    let result;
    try {
      result = await studentInfoCollection.insertOne(document);
    } catch (error) {
      if (error && (error.code === 11000 || /duplicate key|duplicate/i.test(error.message))) {
        return res.status(409).json({ message: 'This student ID is already assigned.' });
      }
      throw error;
    }

    const saved = await studentInfoCollection.findOne({ _id: result.insertedId });
    return res.status(201).json(sanitizeStudentForResponse(saved));
  } catch (error) {
    console.error('POST /api/students failed:', error);
    return res.status(500).json({ message: 'Unable to save student information.' });
  }
});

app.put('/api/students/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const id = new ObjectId(req.params.id);
    const body = req.body || {};
    const required = ['name', 'className', 'studentId'];
    const missing = required.find((field) => !String(body[field] || '').trim());
    if (missing) return res.status(422).json({ message: `${missing} is required.` });

    const nextStudentId = String(body.studentId).trim();
    const existing = await studentInfoCollection.findOne({
      studentId: { $regex: `^${escapeRegex(nextStudentId)}$`, $options: 'i' },
      _id: { $ne: id },
    });
    if (existing) return res.status(409).json({ message: 'This student ID is already assigned.' });

    const updates = {
      name: String(body.name || '').trim(),
      className: String(body.className || '').trim(),
      section: String(body.section || '').trim(),
      studentId: nextStudentId,
      admissionNumber: String(body.admissionNumber || '').trim(),
      parentName: String(body.parentName || '').trim(),
      mobileNumber: String(body.mobileNumber || '').trim(),
      address: String(body.address || '').trim(),
      about: String(body.about || '').trim(),
      hobbies: String(body.hobbies || '').trim(),
      specialNeeds: String(body.specialNeeds || body.special_needs || '').trim(),
      role: String(body.role || '').trim(),
      imageUrl: String(body.imageUrl || '').trim(),
      updatedAt: new Date().toISOString(),
    };

    let result;
    try {
      result = await studentInfoCollection.updateOne({ _id: id }, { $set: updates });
    } catch (error) {
      if (error && (error.code === 11000 || /duplicate key|duplicate/i.test(error.message))) {
        return res.status(409).json({ message: 'This student ID is already assigned.' });
      }
      throw error;
    }

    if (result.matchedCount === 0) return res.status(404).json({ message: 'Student not found.' });
    return res.json(sanitizeStudentForResponse(await studentInfoCollection.findOne({ _id: id })));
  } catch (error) {
    console.error('PUT /api/students/:id failed:', error);
    return res.status(500).json({ message: 'Unable to update student information.' });
  }
});

app.delete('/api/students/:id', requireAdmin, async (req, res) => {
  try {
    await connectMongo();
    const result = await studentInfoCollection.deleteOne({ _id: new ObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ message: 'Student not found.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/students/:id failed:', error);
    return res.status(500).json({ message: 'Unable to delete student information.' });
  }
});

function safeUploadFilename(originalName) {
  const safeName = originalName.replace(/\s+/g, '_');
  return `${Date.now()}-${safeName}`;
}

async function saveFileToGridFS(file, additionalMetadata = {}) {
  if (!imageBucket) {
    throw new Error('GridFS bucket is not initialized');
  }

  const filename = safeUploadFilename(file.originalname);
  const uploadStream = imageBucket.openUploadStream(filename, {
    metadata: {
      contentType: file.mimetype || 'application/octet-stream',
      ...additionalMetadata,
    },
  });

  const readable = Readable.from(file.buffer);
  return new Promise((resolve, reject) => {
    readable.pipe(uploadStream)
      .on('error', reject)
      .on('finish', () => resolve({ id: uploadStream.id, filename }));
  });
}

function buildDefaultDocument() {
  return {
    splashScreen: {
      title: '',
      subtitle: '',
      image: '',
      sinceYear: '',
      enabled: true,
    },
    schoolSettings: {
      schoolName: '',
      schoolQuote: '',
      welcomeText: '',
      schoolWebsite: '',
      runningContent: [],
      schoolLogo: '',
      schoolPoster: '',
      selectedLanguage: '',
      themeColor: '',
    },
    // Home-specific content (editable from Content Edit). Kept separate from
    // schoolContent so the Home page can show its own items without affecting
    // the School page staff content.
    homeContent: [],
    schoolContent: {
      founder: {
        photo: '',
        name: '',
        designation: '',
        visionTitle: '',
        visionDescription: '',
      },
      secretary: {
        photo: '',
        name: '',
        designation: '',
        welcomeTitle: '',
        welcomeMessage: '',
      },
      headmaster: {
        photo: '',
        name: '',
        designation: '',
        messageTitle: '',
        message: '',
      },
      members: [],
    },
    gradePage: {
      grade10: { students: [] },
      grade12: { students: [] },
      sportsAchievements: [],
    },
    updatedAt: new Date().toISOString(),
  };
}

async function getMainPageDocument() {
  return mainPageDocumentCache.get(async () => {
    const collection = await connectMongo();
    return collection.findOne({});
  });
}

async function getMainPageInfoResponseDocument() {
  return mainPageResponseCache.get(async () => {
    const collection = await connectMongo();
    return collection.aggregate(createMainPageInfoResponsePipeline()).next();
  });
}

function sendImageBuffer(req, res, buffer, contentType, cacheKey) {
  const etag = `"${createHash('sha256').update(cacheKey).digest('hex')}"`;
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', buffer.length);
  res.setHeader('ETag', etag);
  res.setHeader('Vary', 'Accept');
  if (req.fresh) return res.status(304).end();
  return res.end(buffer);
}

async function readGridFsImageBuffer(file) {
  if (
    !Number.isSafeInteger(file.length) ||
    file.length <= 0 ||
    file.length > MAX_BUFFERED_IMAGE_BYTES
  ) {
    return null;
  }

  const downloadStream = imageBucket.openDownloadStream(file._id);
  const chunks = [];
  for await (const chunk of downloadStream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks, file.length);
}

async function upsertMainPageDocument(payload, profileImageBaseUrl) {
  const collection = await connectMongo();
  const now = new Date().toISOString();
  let nextPayload = payload;
  if (profileImageBaseUrl && payload?.schoolContent) {
    const current = await collection.findOne(
      {},
      { projection: { schoolContent: 1 } },
    );
    nextPayload = {
      ...payload,
      schoolContent: preserveStoredProfilePhotos(
        payload.schoolContent,
        current?.schoolContent,
        profileImageBaseUrl,
      ),
    };
  }
  const normalized = normalizeMainPageInfoDocument({
    ...buildDefaultDocument(),
    ...nextPayload,
    updatedAt: now,
  });

  const result = await collection.findOneAndUpdate(
    {},
    { $set: normalized },
    { upsert: true, returnDocument: 'after', includeResultMetadata: true }
  );

  mainPageDocumentCache.invalidate();
  mainPageResponseCache.invalidate();
  return result.value || normalized;
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.get('/ready', createMongoReadinessHandler(
  () => mongoInitialized ? client : null,
  mongoDatabase,
));

app.get('/api/mainpage-info/achievements', async (req, res) => {
  try {
    const document = await getMainPageDocument();
    const publicAchievements = projectPublicAchievements(document?.gradePage);
    const imageBaseUrl = `${req.protocol}://${req.get('host')}/api/mainpage-info/image`;
    return res.json(
      rebaseLegacyBackendImageReferences(publicAchievements, imageBaseUrl),
    );
  } catch (error) {
    console.error('GET /api/mainpage-info/achievements failed:', error);
    return res.status(500).json({ message: 'Unable to load public achievements.' });
  }
});

app.post('/api/auth/check-email', async (req, res) => {
  try {
    const body = req.body || {};
    const emailFromBody = String(body.email || '').trim().toLowerCase();
    const presentedToken = readAuthToken(req);
    if (!presentedToken) {
      return res.status(401).json({
        authorized: false,
        message: 'Authentication required.',
      });
    }
    await connectMongo();

    let authorizedRecord;
    let authenticatedUser;
    const appToken = verifyAuthToken(presentedToken);
    if (appToken) {
      authenticatedUser = await userManagementRepository.findByIdentity(
        appToken.userId,
        appToken.role,
      );
      if (!authenticatedUser || emailFromBody !== String(authenticatedUser.email || '').trim().toLowerCase()) {
        return res.status(401).json({
          authorized: false,
          message: 'Invalid authentication token.',
        });
      }
      if (!hasCurrentAuthVersion(appToken, authenticatedUser)) {
        return res.status(401).json({
          authorized: false,
          message: 'Invalid authentication token.',
        });
      }
      authorizedRecord = {
        role: normalizeRole(authenticatedUser.role),
        record: authenticatedUser,
      };
    } else {
      try {
        const decodedToken = await verifyFirebaseTokenFromRequest(req);
        const verifiedEmail = String(decodedToken?.email || '').trim().toLowerCase();
        if (decodedToken?.email_verified !== true || !verifiedEmail ||
            (emailFromBody && emailFromBody !== verifiedEmail)) {
          return res.status(401).json({
            authorized: false,
            message: 'The authenticated account does not match the requested email.',
          });
        }
        authorizedRecord = await findAuthorizedCredentialByEmail(verifiedEmail);
        authenticatedUser = authorizedRecord?.record;
      } catch (error) {
        console.error('Firebase token verification failed:', error.message || error);
        const isConfigurationError = String(error.message || '').includes(
          'Firebase Admin SDK is not configured',
        );
        return res.status(401).json({
          authorized: false,
          message: isConfigurationError
            ? 'Firebase authentication is not configured on the server.'
            : 'Invalid Firebase authentication token.',
        });
      }
    }

    if (!authorizedRecord || !authenticatedUser) {
      return res.status(400).json({
        authorized: false,
        message: 'Your email is not registered with the school. Please contact the school administration.',
      });
    }

    const role = normalizeRole(authorizedRecord.role || authenticatedUser.role);
    const token = signAuthPayload(
      createAuthTokenPayload(authenticatedUser, role),
    );

    return res.status(200).json({
      authorized: true,
      role,
      email: authorizedRecord.record.email,
      mustChangePassword: authenticatedUser.mustChangePassword === true,
      token,
    });
  } catch (error) {
    console.error('POST /api/auth/check-email failed:', error);
    return res.status(500).json({
      authorized: false,
      message: 'Unable to verify the email authorization.',
    });
  }
});

// Authentication - login
app.post('/api/login', async (req, res) => {
  try {
    const body = req.body || {};
    const identifier = (body.identifier || body.email || body.userId || '').toString().trim();
    const password = (body.password || '').toString();

    if (!identifier || !password) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    // Attempt lookup in role-specific credential collections, then legacy users.
    const user = await findCredentialByIdentifier(identifier);

    // Do not reveal whether user exists
    if (!user || !user.password || !isCredentialDocumentAllowed(user)) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ message: 'Invalid email or password' });

    const token = signAuthPayload(
      createAuthTokenPayload(user, normalizeRole(user.role)),
    );
    return res.json({ success: true, token, user: sanitizeUserForResponse(user) });
  } catch (error) {
    console.error(
      'POST /api/login failed:',
      error instanceof Error ? error.name : 'Unknown error',
    );
    return res.status(500).json({ message: 'Unable to authenticate user.' });
  }
});
app.post('/api/upload/school-poster', requireAdmin, upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: 'No poster file was uploaded.' });
  }

  try {
    const saved = await saveFileToGridFS(req.file);
    const url = `${req.protocol}://${req.get('host')}/api/images/${saved.id}`;
    return res.status(200).json({
      url,
      filename: saved.filename,
      originalName: req.file.originalname,
    });
  } catch (error) {
    console.error('POST /api/upload/school-poster failed:', error);
    return res.status(500).json({ message: 'Unable to save the poster image.' });
  }
});

app.post('/api/upload/staff-image', requireRecipientRole(['admin', 'staff']), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'No staff image was uploaded.' });
  try {
    const saved = await saveFileToGridFS(req.file);
    return res.json({
      url: `${req.protocol}://${req.get('host')}/api/images/${saved.id}`,
      filename: saved.filename,
      originalName: req.file.originalname,
    });
  } catch (error) {
    console.error('POST /api/upload/staff-image failed:', error);
    return res.status(500).json({ message: 'Unable to save the staff image.' });
  }
});

app.post('/api/upload/attachment', requireRecipientRole(['admin', 'staff', 'student']), upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: 'No attachment file was uploaded.' });
  }

  try {
    const saved = await saveFileToGridFS(req.file);
    const url = `${req.protocol}://${req.get('host')}/api/images/${saved.id}`;
    return res.status(200).json({
      url,
      filename: saved.filename,
      originalName: req.file.originalname,
    });
  } catch (error) {
    console.error('POST /api/upload/attachment failed:', error);
    return res.status(500).json({ message: 'Unable to save the attachment.' });
  }
});

app.post('/api/upload/medical-report', requireAdmin, upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: 'No medical report file was uploaded.' });
  }

  try {
    const saved = await saveFileToGridFS(req.file, {
      purpose: 'medical-event',
      uploadedBy: String(req.auth.userId || ''),
    });
    const url = `${req.protocol}://${req.get('host')}/api/images/${saved.id}`;
    return res.status(200).json({
      url,
      filename: saved.filename,
      originalName: req.file.originalname,
    });
  } catch (error) {
    console.error('POST /api/upload/medical-report failed:', error);
    return res.status(500).json({ message: 'Unable to save the medical report.' });
  }
});

app.get('/api/mainpage-info', optionalAuthenticateUser, async (req, res) => {
  try {
    const doc = await getMainPageInfoResponseDocument();
    if (!doc) {
      const created = buildDefaultDocument();
      const collection = await connectMongo();
      const result = await collection.findOneAndUpdate(
        {},
        { $set: created },
        { upsert: true, returnDocument: 'after', includeResultMetadata: true }
      );
      mainPageDocumentCache.invalidate();
      mainPageResponseCache.invalidate();
      const baseUrl = `${req.protocol}://${req.get('host')}/api/mainpage-info/image`;
      const response = normalizeMainPageInfoDocument(
        externalizeLargeSchoolPhotos(
          rebaseLegacyBackendImageReferences(result.value || created, baseUrl),
          baseUrl,
        ),
      );
      return res.json(filterMainPageInfoForUser(response, req.auth));
    }

    const hasTopLevelHomeContent = Array.isArray(doc.homeContent) && doc.homeContent.length > 0;
    const legacyHomeContent = doc.schoolContent && Array.isArray(doc.schoolContent.homeContent) ? doc.schoolContent.homeContent : [];
    let selectedHomeContent = doc.homeContent;
    if (!hasTopLevelHomeContent && legacyHomeContent.length > 0) {
      selectedHomeContent = legacyHomeContent;
      console.log('GET /api/mainpage-info: promoting legacy schoolContent.homeContent to homeContent', {
        topLevelCount: (doc.homeContent || []).length,
        legacyCount: legacyHomeContent.length,
      });
    } else if (Array.isArray(doc.homeContent) && legacyHomeContent.length > doc.homeContent.length) {
      selectedHomeContent = legacyHomeContent;
      console.log('GET /api/mainpage-info: using longer legacy schoolContent.homeContent over top-level homeContent', {
        topLevelCount: doc.homeContent.length,
        legacyCount: legacyHomeContent.length,
      });
    }
    doc.homeContent = selectedHomeContent;

    const baseUrl = `${req.protocol}://${req.get('host')}/api/mainpage-info/image`;
    const response = normalizeMainPageInfoDocument(
      externalizeLargeSchoolPhotos(
        rebaseLegacyBackendImageReferences(doc, baseUrl),
        baseUrl,
      ),
    );
    return res.json(filterMainPageInfoForUser(response, req.auth));
  } catch (error) {
    console.error('GET /api/mainpage-info failed:', error);
    return res.status(500).json({ message: 'Unable to load the school configuration.' });
  }
});

app.get('/api/mainpage-info/image/:key', async (req, res) => {
  try {
    const key = String(req.params.key || '');
    const field = getMainPageInfoImageField(key);
    if (!field) return res.status(404).json({ message: 'Image not found.' });

    const collection = await connectMongo();
    const document = await collection.findOne({}, { projection: field.projection });
    let source = parseMainPageInfoImage(document, key);
    if (!source) {
      const storedImage = normalizeImageReference(field.getValue(document));
      const binary = Buffer.isBuffer(storedImage)
        ? storedImage
        : storedImage?._bsontype === 'Binary'
        ? storedImage.value(true)
        : null;
      if (Buffer.isBuffer(binary) && binary.length > 0) {
        const contentType = detectImageContentType(binary);
        if (contentType.startsWith('image/')) {
          source = { buffer: binary, contentType };
        }
      }

      if (!source) {
        const imageBaseUrl = `${req.protocol}://${req.get('host')}/api/mainpage-info/image`;
        const gridFsId = getMainPageInfoImageGridFsId(storedImage, imageBaseUrl);
        if (gridFsId) {
          const [file] = await imageBucket.find({ _id: new ObjectId(gridFsId) })
            .limit(1)
            .toArray();
          const buffer = file ? await readGridFsImageBuffer(file) : null;
          if (buffer) {
            const contentType = detectImageContentType(
              buffer,
              file.metadata?.contentType || file.contentType,
              file.filename,
            );
            if (contentType.startsWith('image/')) {
              source = { buffer, contentType };
            }
          }
        }
      }
    }
    if (!source) return res.status(404).json({ message: 'Image not found.' });

    const sourceHash = createHash('sha256').update(source.buffer).digest('hex');
    let image = await imageVariantCache.getOrCreate(
      `mainpage:${sourceHash}:original`,
      async () => source,
    );
    let cacheKey = `mainpage:${sourceHash}:original`;

    if (acceptsWebp(req.get('accept')) && source.contentType !== 'image/webp') {
      cacheKey = `mainpage:${sourceHash}:webp`;
      try {
        image = await imageVariantCache.getOrCreate(cacheKey, async () => ({
          buffer: await createWebpBuffer(sharp, source.buffer),
          contentType: 'image/webp',
        }));
      } catch (error) {
        console.warn('Main-page profile WebP conversion failed; serving original image:', error.message);
        cacheKey = `mainpage:${sourceHash}:original`;
        image = source;
      }
    }

    return sendImageBuffer(req, res, image.buffer, image.contentType, cacheKey);
  } catch (error) {
    console.error('GET /api/mainpage-info/image/:key failed:', error);
    return res.status(500).json({ message: 'Unable to load the image.' });
  }
});

app.put('/api/mainpage-info', requireAdmin, async (req, res) => {
  try {
    const updated = await upsertMainPageDocument(
      req.body || {},
      `${req.protocol}://${req.get('host')}/api/mainpage-info/image`,
    );
    return res.json(updated);
  } catch (error) {
    console.error('PUT /api/mainpage-info failed:', error);
    return res.status(500).json({ message: 'Unable to save changes. Please try again.' });
  }
});

app.use('/api/mainpage-info/splash', createSplashRouter({
  express,
  requireAdmin,
  getMainPageDocument,
  buildDefaultDocument,
  upsertMainPageDocument,
}));

app.put('/api/mainpage-info/settings', requireAdmin, async (req, res) => {
  try {
    const current = (await getMainPageDocument()) || buildDefaultDocument();
    const updated = await upsertMainPageDocument({
      ...current,
      schoolSettings: req.body || current.schoolSettings,
    });
    return res.json(updated);
  } catch (error) {
    console.error('PUT /api/mainpage-info/settings failed:', error);
    return res.status(500).json({ message: 'Unable to save changes. Please try again.' });
  }
});

app.put('/api/mainpage-info/content', requireAdmin, async (req, res) => {
  try {
    const current = (await getMainPageDocument()) || buildDefaultDocument();
    const body = req.body || {};

    // If payload explicitly provides homeContent, treat it as an update to the
    // separate homeContent array (used by the app Home page). Otherwise treat
    // the payload as the schoolContent object to preserve existing behavior.
    let updatedDoc;
    if (Object.prototype.hasOwnProperty.call(body, 'homeContent')) {
      const homeContent = Array.isArray(body.homeContent) ? body.homeContent : [];
      console.log('PUT /api/mainpage-info/content: saving top-level homeContent count', homeContent.length);
      updatedDoc = await upsertMainPageDocument({
        ...current,
        homeContent,
        schoolContent: {
          ...current.schoolContent,
          homeContent,
        },
      }, `${req.protocol}://${req.get('host')}/api/mainpage-info/image`);
    } else {
      const nextSchoolContent = body || current.schoolContent;
      const legacyHomeContent = nextSchoolContent && Array.isArray(nextSchoolContent.homeContent)
        ? nextSchoolContent.homeContent
        : current.homeContent;
      console.log('PUT /api/mainpage-info/content: saving schoolContent with homeContent count', legacyHomeContent.length);

      updatedDoc = await upsertMainPageDocument({
        ...current,
        schoolContent: nextSchoolContent,
        homeContent: legacyHomeContent,
      }, `${req.protocol}://${req.get('host')}/api/mainpage-info/image`);
    }

    console.log('PUT /api/mainpage-info/content: stored document with homeContent count', (updatedDoc.homeContent || []).length);
    return res.json(updatedDoc);
  } catch (error) {
    console.error('PUT /api/mainpage-info/content failed:', error);
    return res.status(500).json({ message: 'Unable to save changes. Please try again.' });
  }
});

app.put('/api/mainpage-info/grades', requireAdmin, async (req, res) => {
  try {
    const current = (await getMainPageDocument()) || buildDefaultDocument();
    const updated = await upsertMainPageDocument({
      ...current,
      gradePage: req.body || current.gradePage,
    });
    return res.json(updated);
  } catch (error) {
    console.error('PUT /api/mainpage-info/grades failed:', error);
    return res.status(500).json({ message: 'Unable to save changes. Please try again.' });
  }
});

app.get('/api/images/:id', async (req, res, next) => {
  if (!imageBucket) {
    return res.status(503).json({ message: 'Image storage is not initialized.' });
  }

  const idParam = req.params.id;

  try {
    const fileFilter = ObjectId.isValid(idParam)
      ? { _id: new ObjectId(idParam) }
      : { filename: idParam };
    const [file] = await imageBucket.find(fileFilter).limit(1).toArray();
    if (!file) return res.status(404).json({ message: 'Image not found.' });

    const legacyReferencePattern = `(?:/api/images/|/uploads/)?${escapeRegex(idParam)}(?:[?#].*)?$`;
    const isMedicalReport = file.metadata?.purpose === 'medical-event' ||
      Boolean(await medicalEventCollection.findOne({
        reportImage: { $regex: legacyReferencePattern },
      }));

    const streamImage = () => {
      const contentType = detectImageContentType(
        null,
        file.metadata?.contentType || file.contentType,
        file.filename,
      );
      const uploadedAt = file.uploadDate ? file.uploadDate.getTime() : 0;
      const etag = `"${file._id.toString()}-${file.length}-${uploadedAt}"`;
      res.setHeader('Cache-Control', isMedicalReport
        ? 'private, no-store'
        : 'private, max-age=31536000, immutable');
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', file.length);
      res.setHeader('ETag', etag);
      res.setHeader('Vary', 'Accept');
      if (req.fresh && !isMedicalReport) return res.status(304).end();

      const downloadStream = imageBucket.openDownloadStream(file._id);
      downloadStream.on('error', (error) => {
        console.error('GET /api/images/:id failed:', error);
        if (res.headersSent) return res.destroy(error);
        if (error.code === 'ENOENT' || error.message?.includes('FileNotFound')) {
          return res.status(404).json({ message: 'Image not found.' });
        }
        return res.status(500).json({ message: 'Unable to load the image.' });
      });
      return downloadStream.pipe(res);
    };

    const declaredType = file.metadata?.contentType || file.contentType;
    const filenameType = detectImageContentType(null, declaredType, file.filename);
    if (
      !isMedicalReport &&
      filenameType.startsWith('image/') &&
      acceptsWebp(req.get('accept'))
    ) {
      const sourceCacheKey = `gridfs:${file._id}:${file.length}:${file.uploadDate?.getTime() || 0}`;
      const source = await imageVariantCache.getOrCreate(sourceCacheKey, async () => {
        const buffer = await readGridFsImageBuffer(file);
        if (!buffer) return { buffer: Buffer.alloc(0), contentType: filenameType };
        return {
          buffer,
          contentType: detectImageContentType(buffer, declaredType, file.filename),
        };
      });
      if (source.buffer.length > 0 && source.contentType.startsWith('image/')) {
        if (source.contentType === 'image/webp') {
          return sendImageBuffer(req, res, source.buffer, source.contentType, sourceCacheKey);
        }

        const webpCacheKey = `${sourceCacheKey}:webp`;
        try {
          const webp = await imageVariantCache.getOrCreate(webpCacheKey, async () => ({
            buffer: await createWebpBuffer(sharp, source.buffer),
            contentType: 'image/webp',
          }));
          return sendImageBuffer(req, res, webp.buffer, webp.contentType, webpCacheKey);
        } catch (error) {
          console.warn('GridFS WebP conversion failed; serving original image:', error.message);
          return streamImage();
        }
      }
    }

    if (isMedicalReport) {
      res.setHeader('Cache-Control', 'private, no-store');
      return requireAdmin(req, res, (error) => {
        if (error) return next(error);
        return streamImage();
      });
    }
    return streamImage();
  } catch (error) {
    console.error('GET /api/images/:id failed:', error);
    return res.status(500).json({ message: 'Unable to load the image.' });
  }
});

app.get('/uploads/:filename', async (req, res, next) => {
  if (!imageBucket) {
    return res.status(503).json({ message: 'Image storage is not initialized.' });
  }

  try {
    const files = await imageBucket.find({ filename: req.params.filename }).toArray();
    if (!files || files.length === 0) {
      return res.status(404).json({ message: 'Image not found.' });
    }

    const fileDoc = files[0];
    const filename = req.params.filename;
    const legacyReferencePattern = `(?:/api/images/|/uploads/)?${escapeRegex(filename)}(?:[?#].*)?$`;
    const isMedicalReport = fileDoc.metadata?.purpose === 'medical-event' ||
      Boolean(await medicalEventCollection.findOne({
        reportImage: { $regex: legacyReferencePattern },
      }));
    const streamImage = () => {
      const contentType = detectImageContentType(
        null,
        fileDoc.metadata?.contentType || fileDoc.contentType,
        fileDoc.filename,
      );
      const uploadedAt = fileDoc.uploadDate ? fileDoc.uploadDate.getTime() : 0;
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', fileDoc.length);
      res.setHeader('Cache-Control', isMedicalReport
        ? 'private, no-store'
        : 'private, max-age=31536000, immutable');
      res.setHeader('ETag', `"${fileDoc._id.toString()}-${fileDoc.length}-${uploadedAt}"`);
      res.setHeader('Vary', 'Accept');
      if (req.fresh && !isMedicalReport) return res.status(304).end();
      const downloadStream = imageBucket.openDownloadStream(fileDoc._id);
      return downloadStream.pipe(res);
    };

    if (isMedicalReport) {
      res.setHeader('Cache-Control', 'private, no-store');
      return requireAdmin(req, res, (authError) => {
        if (authError) return next(authError);
        return streamImage();
      });
    }
    return streamImage();
  } catch (error) {
    console.error('GET /uploads/:filename fallback failed:', error);
    return res.status(500).json({ message: 'Unable to load the image.' });
  }
});

// ============= CLASS PHOTOS ENDPOINTS =============

app.get('/api/groups/:groupId/photos', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    if (!groupId) {
      return res.status(400).json({ message: 'Group ID is required.' });
    }
    
    const photos = await classPhotosCollection
      .find({ groupId: { $in: groupIdVariants(groupId) } })
      .sort({ uploadedAt: -1 })
      .toArray();
    return res.json(photos.map(photo => ({
      id: photo._id ? photo._id.toString() : photo.id,
      groupId: photo.groupId,
      imageUrl: photo.imageUrl,
      caption: photo.caption || '',
      uploadedAt: photo.uploadedAt,
      uploadedBy: photo.uploadedBy || '',
    })));
  } catch (error) {
    console.error('GET /api/groups/:groupId/photos failed:', error);
    return res.status(500).json({ message: 'Unable to load photos.' });
  }
});

app.post('/api/groups/:groupId/photos', upload.single('file'), async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const caption = (req.body.caption || '').trim();
    
    if (!req.file) {
      return res.status(400).json({ message: 'No photo file provided.' });
    }

    const now = new Date();
    const imageUrl = await uploadGroupPhotoToGridFS(
      imageBucket,
      req.file,
      (fileId) => `${req.protocol}://${req.get('host')}/api/images/${fileId}`,
    );

    const photo = {
      groupId,
      imageUrl,
      caption,
      uploadedAt: now.toISOString(),
      uploadedBy: req.body.uploadedBy || 'Teacher',
    };

    const result = await classPhotosCollection.insertOne(photo);
    return res.status(201).json({
      id: result.insertedId.toString(),
      ...photo,
    });
  } catch (error) {
    console.error('POST /api/groups/:groupId/photos failed:', error);
    return res.status(500).json({ message: 'Unable to upload photo.' });
  }
});

app.put('/api/groups/:groupId/photos/:photoId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const photoId = (req.params.photoId || '').trim();
    const caption = (req.body.caption || '').trim();

    let selector;
    try {
      selector = { _id: new ObjectId(photoId), groupId: { $in: groupIdVariants(groupId) } };
    } catch (_) {
      selector = { id: photoId, groupId: { $in: groupIdVariants(groupId) } };
    }

    const result = await classPhotosCollection.findOneAndUpdate(
      selector,
      { $set: { caption } },
      { returnDocument: 'after' }
    );

    if (!result.value) {
      return res.status(404).json({ message: 'Photo not found.' });
    }

    const photo = result.value;
    return res.json({
      id: photo._id ? photo._id.toString() : photo.id,
      groupId: photo.groupId,
      imageUrl: photo.imageUrl,
      caption: photo.caption || '',
      uploadedAt: photo.uploadedAt,
      uploadedBy: photo.uploadedBy || '',
    });
  } catch (error) {
    console.error('PUT /api/groups/:groupId/photos/:photoId failed:', error);
    return res.status(500).json({ message: 'Unable to update photo.' });
  }
});

app.delete('/api/groups/:groupId/photos/:photoId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const photoId = (req.params.photoId || '').trim();

    let selector;
    try {
      selector = { _id: new ObjectId(photoId), groupId: { $in: groupIdVariants(groupId) } };
    } catch (_) {
      selector = { id: photoId, groupId: { $in: groupIdVariants(groupId) } };
    }

    const result = await classPhotosCollection.deleteOne(selector);
    if (!result.deletedCount) {
      return res.status(404).json({ message: 'Photo not found.' });
    }
    return res.status(204).send();
  } catch (error) {
    console.error('DELETE /api/groups/:groupId/photos/:photoId failed:', error);
    return res.status(500).json({ message: 'Unable to delete photo.' });
  }
});

// ============= CLASS NEWS ENDPOINTS =============

app.get('/api/groups/:groupId/news', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const news = await classNewsCollection
      .find({ groupId: { $in: groupIdVariants(groupId) } })
      .sort({ publishedAt: -1 })
      .toArray();
    return res.json(news.map(item => ({
      id: item._id ? item._id.toString() : item.id,
      groupId: item.groupId,
      title: item.title,
      description: item.description || '',
      imageUrl: item.imageUrl || '',
      publishedAt: item.publishedAt,
      publishedBy: item.publishedBy || '',
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })));
  } catch (error) {
    console.error('GET /api/groups/:groupId/news failed:', error);
    return res.status(500).json({ message: 'Unable to load news.' });
  }
});

app.post('/api/groups/:groupId/news', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const title = (req.body.title || '').trim();
    const description = (req.body.description || '').trim();
    const imageUrl = (req.body.imageUrl || '').trim();
    const publishedAt = req.body.publishedAt || new Date().toISOString();

    if (!title) {
      return res.status(422).json({ message: 'News title is required.' });
    }

    const now = new Date().toISOString();
    const newsItem = {
      groupId,
      title,
      description,
      imageUrl,
      publishedAt,
      publishedBy: req.body.publishedBy || 'Teacher',
      createdAt: now,
      updatedAt: now,
    };

    const result = await classNewsCollection.insertOne(newsItem);
    return res.status(201).json({
      id: result.insertedId.toString(),
      ...newsItem,
    });
  } catch (error) {
    console.error('POST /api/groups/:groupId/news failed:', error);
    return res.status(500).json({ message: 'Unable to create news.' });
  }
});

app.put('/api/groups/:groupId/news/:newsId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const newsId = (req.params.newsId || '').trim();
    const title = (req.body.title || '').trim();
    const description = (req.body.description || '').trim();
    const imageUrl = (req.body.imageUrl || '').trim();
    const publishedAt = req.body.publishedAt || new Date().toISOString();

    if (!title) {
      return res.status(422).json({ message: 'News title is required.' });
    }

    let selector;
    try {
      selector = { _id: new ObjectId(newsId), groupId: { $in: groupIdVariants(groupId) } };
    } catch (_) {
      selector = { id: newsId, groupId: { $in: groupIdVariants(groupId) } };
    }

    const result = await classNewsCollection.findOneAndUpdate(
      selector,
      { $set: { title, description, imageUrl, publishedAt, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' }
    );

    if (!result.value) {
      return res.status(404).json({ message: 'News not found.' });
    }

    const item = result.value;
    return res.json({
      id: item._id ? item._id.toString() : item.id,
      groupId: item.groupId,
      title: item.title,
      description: item.description || '',
      imageUrl: item.imageUrl || '',
      publishedAt: item.publishedAt,
      publishedBy: item.publishedBy || '',
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    });
  } catch (error) {
    console.error('PUT /api/groups/:groupId/news/:newsId failed:', error);
    return res.status(500).json({ message: 'Unable to update news.' });
  }
});

app.delete('/api/groups/:groupId/news/:newsId', async (req, res) => {
  try {
    await connectMongo();
    const groupId = (req.params.groupId || '').trim();
    const newsId = (req.params.newsId || '').trim();

    let selector;
    try {
      selector = { _id: new ObjectId(newsId), groupId: { $in: groupIdVariants(groupId) } };
    } catch (_) {
      selector = { id: newsId, groupId: { $in: groupIdVariants(groupId) } };
    }

    const result = await classNewsCollection.deleteOne(selector);
    if (!result.deletedCount) {
      return res.status(404).json({ message: 'News not found.' });
    }
    return res.status(204).send();
  } catch (error) {
    console.error('DELETE /api/groups/:groupId/news/:newsId failed:', error);
    return res.status(500).json({ message: 'Unable to delete news.' });
  }
});

app.get('/', (req, res) => {
  res.json({
    message: 'Backend is running',
    mongodbUri: process.env.MONGODB_URI ? 'configured' : 'not configured'
  });
});

// Debug-only route: list registered routes when explicitly enabled.
// Enable by setting SHOW_REGISTERED_ROUTES=true in the environment (do not enable in permanent production).
if (process.env.SHOW_REGISTERED_ROUTES === 'true') {
  app.get('/api/_routes', (req, res) => {
    try {
      const routes = [];
      if (app && app._router && Array.isArray(app._router.stack)) {
        app._router.stack.forEach((layer) => {
          if (layer.route && layer.route.path) {
            const methods = Object.keys(layer.route.methods).map((m) => m.toUpperCase()).join(',');
            routes.push({ path: layer.route.path, methods });
          }
        });
      }
      return res.json({ success: true, routes });
    } catch (e) {
      console.error('Error listing routes:', e);
      return res.status(500).json({ success: false });
    }
  });
}

async function startServer() {
  try {
    await connectMongo();
    console.log('Connected to MongoDB');
  } catch (_error) {
    console.warn('Starting HTTP server without MongoDB; /ready remains unavailable until a retry succeeds.');
  }

  // If requested via environment, log the registered routes to help diagnose
  // deployment problems (e.g., missing routes in the deployed instance).
  if (process.env.SHOW_REGISTERED_ROUTES === 'true') {
    try {
      const routeList = [];
      if (app && app._router && Array.isArray(app._router.stack)) {
        app._router.stack.forEach((layer) => {
          if (layer.route && layer.route.path) {
            const methods = Object.keys(layer.route.methods).map((m) => m.toUpperCase()).join(',');
            routeList.push(`${methods} ${layer.route.path}`);
          }
        });
      }
      console.log('REGISTERED ROUTES:', routeList.join(' | '));
    } catch (e) {
      console.warn('Failed to list registered routes:', e && e.message);
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Backend listening on port ${port}`);
  });
}

startServer();
