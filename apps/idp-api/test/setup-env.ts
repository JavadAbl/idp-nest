/**
 * e2e environment defaults.
 *
 * The IdP requires REDIS_URL (config validation fails without it). The suites
 * do not connect to a server — they inject ioredis-mock over IAM_REDIS (see
 * test/support/idp-test-app.ts) — but the URL still has to parse at boot, so
 * a harmless localhost default is supplied here. A real REDIS_URL in the
 * environment (or in apps/idp-api/.env) always wins.
 */
process.env.REDIS_URL ??= 'redis://localhost:6379';
