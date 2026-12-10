const SCHOOL_MONGODB_DATABASE = 'ms_global_school';
const SCHOOL_MONGODB_HOST = 'cluster0.ejwakza.mongodb.net';
const LEGACY_MONGODB_HOST = 'schoolapp1.gwlwksp.mongodb.net';

function readBackendConfig(environment) {
  const nodeEnv = environment.NODE_ENV || 'development';
  const configuredDatabase = environment.MONGODB_DATABASE;
  const configuredPort = environment.PORT;

  return {
    nodeEnv,
    port: configuredPort === undefined || configuredPort === ''
      ? 3001
      : Number(configuredPort),
    mongoUri: environment.MONGODB_URI,
    mongoDatabase: configuredDatabase || SCHOOL_MONGODB_DATABASE,
    hasExplicitMongoDatabase: Boolean(configuredDatabase),
    runStartupMigrations: environment.RUN_STARTUP_MIGRATIONS,
  };
}

function validateBackendConfig(config) {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  if (config.nodeEnv === 'production' && !config.hasExplicitMongoDatabase) {
    throw new Error('MONGODB_DATABASE must be explicitly configured in production.');
  }
  if (config.mongoDatabase !== SCHOOL_MONGODB_DATABASE) {
    throw new Error(`MONGODB_DATABASE must be ${SCHOOL_MONGODB_DATABASE}.`);
  }
  if (config.mongoUri) validateMongoUri(config.mongoUri);
  if (config.nodeEnv === 'production') {
    validateSchoolMongoTarget(config);
  }
}

function validateFirebaseServiceAccountProject(serviceAccount, projectId) {
  if (typeof serviceAccount?.project_id !== 'string' || serviceAccount.project_id !== projectId) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT project_id must match FIREBASE_PROJECT_ID.');
  }
}

function validateMongoUri(uri) {
  if (typeof uri !== 'string' || !uri.trim()) {
    throw new Error('MongoDB URI is not configured');
  }

  let parsed;
  try {
    parsed = new URL(uri);
  } catch (_error) {
    throw new Error('MONGODB_URI is malformed.');
  }

  if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('MONGODB_URI must contain a MongoDB scheme and hostname.');
  }
  if (parsed.hostname.toLowerCase() === LEGACY_MONGODB_HOST) {
    throw new Error('MONGODB_URI points to a prohibited legacy MongoDB cluster.');
  }
  if (parsed.protocol === 'mongodb+srv:' && parsed.port) {
    throw new Error('MONGODB_URI must not specify a port when using mongodb+srv.');
  }

  return parsed;
}

function validateSchoolMongoTarget(config) {
  if (config.mongoDatabase !== SCHOOL_MONGODB_DATABASE) {
    throw new Error(`MONGODB_DATABASE must be ${SCHOOL_MONGODB_DATABASE}.`);
  }

  const parsed = validateMongoUri(config.mongoUri);
  if (parsed.hostname.toLowerCase() !== SCHOOL_MONGODB_HOST) {
    throw new Error('MONGODB_URI points to an unapproved M.S Global School cluster hostname.');
  }

  return config.mongoUri;
}

async function runStartupDatabaseSetup(setting, { ensureIndexes, migrations }) {
  if (setting !== 'true') return false;

  await ensureIndexes();
  for (const migration of migrations) {
    await migration();
  }
  return true;
}

function collectMongoFailureDetails(error) {
  const diagnostics = [];
  const pending = [error];
  const visited = new Set();

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    diagnostics.push({
      code: current.code,
      codeName: current.codeName,
      name: current.name,
      message: String(current.message || ''),
    });
    for (const nested of [current.cause, current.originalError, current.error, current.reason]) {
      if (nested && typeof nested === 'object') pending.push(nested);
    }
    if (current.servers instanceof Map) {
      pending.push(...Array.from(current.servers.values()));
    }
  }

  return diagnostics;
}

function isRetryableMongoConnectionFailure(error) {
  const diagnostics = collectMongoFailureDetails(error);
  const hasCode = (...codes) => diagnostics.some((entry) => codes.includes(entry.code));
  const hasName = (...names) => diagnostics.some((entry) => names.includes(entry.name));
  const hasCodeName = (...names) => diagnostics.some((entry) => names.includes(entry.codeName));
  const hasMessage = (pattern) => diagnostics.some((entry) => pattern.test(entry.message));

  if (
    hasCode(13, 18) ||
    hasCodeName('AuthenticationFailed', 'Unauthorized') ||
    hasMessage(/authentication failed|bad auth|not authorized|unauthorized/i) ||
    hasMessage(/MongoDB URI is not configured|MONGODB_URI is malformed|MongoDB URI must/i) ||
    hasCode('CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT') ||
    hasMessage(/TLS handshake|certificate verify|certificate has expired/i)
  ) {
    return false;
  }

  return hasCode(
    'ETIMEDOUT',
    'ESOCKETTIMEDOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'EAI_AGAIN',
  ) || hasName('MongoNetworkError', 'MongoServerSelectionError');
}

function createMongoConnector({
  getUri,
  initialize,
  onFailure,
  now = Date.now,
  initialRetryDelayMs = 500,
  maxRetryDelayMs = 30000,
}) {
  if (
    typeof now !== 'function' ||
    !Number.isFinite(initialRetryDelayMs) ||
    initialRetryDelayMs < 0 ||
    !Number.isFinite(maxRetryDelayMs) ||
    maxRetryDelayMs < initialRetryDelayMs
  ) {
    throw new RangeError('MongoDB retry delay configuration is invalid.');
  }

  let connectionPromise;
  let failedUri;
  let lastError;
  let retryAfter = 0;
  let retryAttempt = 0;

  return async function connectMongo() {
    const uri = getUri();
    if (connectionPromise) return connectionPromise;
    if (failedUri !== undefined && uri !== failedUri) {
      failedUri = undefined;
      lastError = undefined;
      retryAfter = 0;
      retryAttempt = 0;
    }
    if (retryAfter === Number.POSITIVE_INFINITY || now() < retryAfter) {
      throw lastError;
    }

    try {
      validateMongoUri(uri);
    } catch (error) {
      failedUri = uri;
      lastError = error;
      retryAfter = Number.POSITIVE_INFINITY;
      onFailure(error);
      throw error;
    }

    connectionPromise = Promise.resolve()
      .then(initialize)
      .then((result) => {
        failedUri = undefined;
        lastError = undefined;
        retryAfter = 0;
        retryAttempt = 0;
        return result;
      })
      .catch((error) => {
        connectionPromise = null;
        failedUri = uri;
        lastError = error;
        if (isRetryableMongoConnectionFailure(error)) {
          retryAfter = now() + Math.min(
            initialRetryDelayMs * (2 ** retryAttempt),
            maxRetryDelayMs,
          );
          retryAttempt += 1;
        } else {
          retryAfter = Number.POSITIVE_INFINITY;
        }
        onFailure(error);
        throw error;
      });
    return connectionPromise;
  };
}

function describeMongoConnectionFailure(error) {
  const diagnostics = collectMongoFailureDetails(error);
  const hasCode = (...codes) => diagnostics.some((entry) => codes.includes(entry.code));
  const hasName = (...names) => diagnostics.some((entry) => names.includes(entry.name));
  const hasCodeName = (...names) => diagnostics.some((entry) => names.includes(entry.codeName));
  const hasMessage = (pattern) => diagnostics.some((entry) => pattern.test(entry.message));

  if (hasMessage(/MongoDB URI is not configured|MONGODB_URI is malformed|MongoDB URI must/i)) {
    return 'MongoDB URI configuration is missing or invalid. Verify the Render MONGODB_URI value and MongoDB URI format. Credentials withheld.';
  }
  if (hasMessage(/unexpected cluster hostname/i)) {
    return 'MongoDB URI points to an unexpected Atlas cluster for this service. URI and credentials withheld.';
  }
  if (hasCode(18) || hasCodeName('AuthenticationFailed') ||
      hasMessage(/\bbad auth\b|authentication failed/i)) {
    return 'MongoDB authentication was rejected. Verify the Atlas database username, password, auth database, and URL-encoding of reserved password characters. URI and error details withheld.';
  }
  if (hasCode(13) || hasCodeName('Unauthorized') ||
      hasMessage(/not authorized|unauthorized/i)) {
    return 'MongoDB connected but the database user lacks permission for the requested operation. Verify its role on the configured database. URI and error details withheld.';
  }
  if (hasCode('ENOTFOUND', 'EAI_AGAIN') || hasMessage(/getaddrinfo|dns lookup/i)) {
    return 'MongoDB DNS resolution failed. Verify the Atlas hostname and DNS/network configuration. URI and error details withheld.';
  }
  if (hasCode('CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT') ||
      hasMessage(/TLS handshake|certificate verify|certificate has expired/i)) {
    return 'MongoDB TLS validation failed. Verify runtime certificate trust and TLS interception settings. URI and error details withheld.';
  }
  if (hasCode('ETIMEDOUT', 'ESOCKETTIMEDOUT') ||
      hasMessage(/timed?\s*out|server selection.*timeout/i)) {
    return 'MongoDB connection timed out. Verify Atlas network access and Render egress configuration. URI and error details withheld.';
  }
  if (hasCode('ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH') ||
      hasName('MongoNetworkError')) {
    return 'MongoDB network connection failed. Verify Atlas network access and Render egress configuration. URI and error details withheld.';
  }

  const errorTypes = [...new Set(diagnostics.map((entry) => entry.name)
    .filter((name) => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name)))];
  const errorCodes = [...new Set(diagnostics.map((entry) => entry.code)
    .filter((code) => Number.isSafeInteger(code) ||
      (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,48}$/.test(code))))];
  const summary = [
    errorTypes.length > 0 ? `types=${errorTypes.join(',')}` : '',
    errorCodes.length > 0 ? `codes=${errorCodes.join(',')}` : '',
  ].filter(Boolean).join('; ');
  return `MongoDB connection failed${summary ? ` (${summary})` : ''}. Verify Render environment settings, Atlas network access, and MongoDB availability. URI and error details withheld.`;
}

function getMongoConnectionDiagnostics(error, { uri, database } = {}) {
  let uriFormat = 'missing';
  let uriProtocol = null;
  let schoolClusterMatches = false;
  let credentialsPresent = false;
  let credentialsEncodingValid = null;
  let uriDatabaseName = null;
  let uriDatabaseNameEncodingValid = null;
  let tlsEnabled = null;

  if (typeof uri === 'string' && uri.trim()) {
    try {
      const parsed = new URL(uri);
      uriProtocol = parsed.protocol.replace(/:$/, '');
      schoolClusterMatches = parsed.hostname.toLowerCase() === SCHOOL_MONGODB_HOST;
      credentialsPresent = Boolean(parsed.username && parsed.password);
      if (credentialsPresent) {
        const schemeEnd = uri.indexOf('://') + 3;
        const authority = uri.slice(schemeEnd).split(/[/?#]/, 1)[0];
        const userInfo = authority.slice(0, authority.lastIndexOf('@'));
        const separator = userInfo.indexOf(':');
        const rawUsername = separator < 0 ? '' : userInfo.slice(0, separator);
        const rawPassword = separator < 0 ? '' : userInfo.slice(separator + 1);
        const hasValidEscapes = (value) => !/%(?![0-9a-f]{2})/i.test(value);
        const hasNoUnescapedReservedCharacters = (value) => !/[/:?#\[\]@\s]/.test(value);
        credentialsEncodingValid = separator >= 0 &&
          hasValidEscapes(rawUsername) &&
          hasValidEscapes(rawPassword) &&
          hasNoUnescapedReservedCharacters(rawUsername) &&
          hasNoUnescapedReservedCharacters(rawPassword);
      }

      const rawDatabaseName = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      if (rawDatabaseName) {
        try {
          uriDatabaseName = decodeURIComponent(rawDatabaseName);
          uriDatabaseNameEncodingValid = true;
        } catch (_error) {
          uriDatabaseNameEncodingValid = false;
        }
      }

      const tlsSetting = parsed.searchParams.get('tls') ?? parsed.searchParams.get('ssl');
      tlsEnabled = tlsSetting === null
        ? parsed.protocol === 'mongodb+srv:'
        : !['false', '0'].includes(tlsSetting.toLowerCase());
      if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol)) {
        uriFormat = 'unsupported_protocol';
      } else if (!parsed.hostname) {
        uriFormat = 'missing_hostname';
      } else if (parsed.protocol === 'mongodb+srv:' && parsed.port) {
        uriFormat = 'srv_uri_has_port';
      } else {
        uriFormat = 'valid';
      }
    } catch (_error) {
      uriFormat = 'malformed';
    }
  }

  return {
    reason: describeMongoConnectionFailure(error),
    mongoUriConfigured: typeof uri === 'string' && uri.trim().length > 0,
    databaseName: typeof database === 'string' && database.length > 0 ? database : null,
    uriDatabaseName,
    uriDatabaseNameEncodingValid,
    uriDatabaseNameMatchesConfigured: uriDatabaseName === null ||
      typeof database !== 'string' || database.length === 0
      ? null
      : uriDatabaseName === database,
    uriFormat,
    uriProtocol,
    schoolClusterMatches,
    credentialsPresent,
    credentialsEncodingValid,
    tlsEnabled,
  };
}

function createMongoReadinessHandler(getClient, databaseName) {
  return async (_req, res) => {
    const client = getClient();
    if (!client) {
      return res.status(503).json({ status: 'not_ready' });
    }

    try {
      await client.db(databaseName).command({ ping: 1 });
      return res.status(200).json({ status: 'ready' });
    } catch (_error) {
      console.warn('MongoDB readiness ping failed.');
      return res.status(503).json({ status: 'not_ready' });
    }
  };
}

async function uploadGroupPhotoToGridFS(imageBucket, file, createUrl) {
  if (!imageBucket) {
    throw new Error('GridFS bucket is not initialized');
  }

  const uploadStream = imageBucket.openUploadStream(file.originalname, {
    metadata: { contentType: file.mimetype },
  });

  await new Promise((resolve, reject) => {
    uploadStream.on('finish', resolve);
    uploadStream.on('error', reject);
    uploadStream.end(file.buffer);
  });

  return createUrl(uploadStream.id);
}

module.exports = {
  createMongoReadinessHandler,
  createMongoConnector,
  describeMongoConnectionFailure,
  getMongoConnectionDiagnostics,
  isRetryableMongoConnectionFailure,
  readBackendConfig,
  runStartupDatabaseSetup,
  uploadGroupPhotoToGridFS,
  validateBackendConfig,
  validateFirebaseServiceAccountProject,
  validateMongoUri,
  validateSchoolMongoTarget,
};
