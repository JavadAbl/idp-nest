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

/**
 * The e2e suites log in as the dev fixture user (`jdoe` /
 * `domain-password-123`), which the AD source only knows about in dev mode.
 *
 * This is an OVERRIDE, not a default, and deliberately so: with
 * IDENTITY_DEV_MODE=false the resolver performs a real LDAP bind, so `jdoe`
 * logins fail with "invalid credentials" against a domain controller the
 * tests never meant to contact — and the failure presents as a product bug
 * rather than a local .env difference. A dev machine pointed at a real DC
 * (which is a legitimate manual-testing setup) must not silently change what
 * the suite is testing.
 *
 * Set IDP_E2E_ALLOW_REAL_AD=true to opt out and let the .env value stand.
 */
if (process.env.IDP_E2E_ALLOW_REAL_AD !== 'true') {
  // Trimmed: a stray trailing space fails the config's enum validation.
  process.env.IDENTITY_DEV_MODE = 'true';
}


