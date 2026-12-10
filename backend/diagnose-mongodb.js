const { MongoClient } = require('mongodb');
const {
  getMongoConnectionDiagnostics,
  readBackendConfig,
  validateBackendConfig,
  validateSchoolMongoTarget,
} = require('./staging_safety');

async function main() {
  const config = readBackendConfig(process.env);
  validateBackendConfig(config);

  if (config.runStartupMigrations !== 'false') {
    throw new Error('Read-only MongoDB diagnostic requires RUN_STARTUP_MIGRATIONS=false.');
  }

  const uri = validateSchoolMongoTarget(config);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });

  try {
    await client.connect();
    const database = client.db(config.mongoDatabase);
    await database.command({ ping: 1 });
    await Promise.all([
      database.collection('mainPageInfo').findOne({}, { projection: { _id: 1 } }),
      database.collection('schoolnews').findOne({}, { projection: { _id: 1 } }),
    ]);
    console.log('Read-only MongoDB ping and main-page/news read checks succeeded for M.S Global School.');
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  const config = readBackendConfig(process.env);
  console.error(JSON.stringify(getMongoConnectionDiagnostics(error, {
    uri: config.mongoUri,
    database: config.mongoDatabase,
  })));
  process.exitCode = 1;
});
