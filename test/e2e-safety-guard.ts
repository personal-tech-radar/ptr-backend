const REQUIRED_E2E_TARGET = 'ptr-e2e';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

if (process.env.E2E_DB_TARGET !== REQUIRED_E2E_TARGET) {
  throw new Error(
    `Refusing E2E execution: E2E_DB_TARGET must be ${REQUIRED_E2E_TARGET}. ` +
      'Use npm run test:e2e:isolated.',
  );
}

if (
  !LOCAL_HOSTS.has(process.env.DB_HOST ?? '') ||
  process.env.DB_PORT !== '55432' ||
  process.env.DB_NAME !== 'ptr'
) {
  throw new Error(
    'Refusing E2E execution: DB_HOST/DB_PORT must target the isolated ptr-e2e mapping on 55432.',
  );
}

if (!LOCAL_HOSTS.has(process.env.REDIS_HOST ?? '') || process.env.REDIS_PORT !== '56379') {
  throw new Error(
    'Refusing E2E execution: REDIS_HOST/REDIS_PORT must target the isolated ptr-e2e mapping on 56379.',
  );
}

if (process.env.RESEND_BASE_URL !== 'http://127.0.0.1:3400') {
  throw new Error(
    'Refusing E2E execution: RESEND_BASE_URL must target the local mock-mail capture on port 3400.',
  );
}
