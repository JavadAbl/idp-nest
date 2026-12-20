import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Shared OIDC client fixtures for the e2e suites.
 *
 * The seed no longer registers test clients — every suite that logs in
 * through a client ensures its own fixture clients here. Upserts are
 * idempotent and never delete rows another suite may still be using.
 */
export const HR_CLIENT = {
  clientId: 'fixture-hr-client',
  clientSecret: 'fixture-hr-secret',
  redirect: 'http://localhost:4100/api/auth/callback',
  callback: 'http://localhost:4100/callback',
  postLogoutRedirect: 'http://localhost:4100/',
  resource: 'http://localhost:3000/rs/hr',
  namespace: 'hr',
} as const;

export const SALES_CLIENT = {
  clientId: 'fixture-sales-client',
  clientSecret: 'fixture-sales-secret',
  redirect: 'http://localhost:4200/api/auth/callback',
  postLogoutRedirect: 'http://localhost:4200/',
  resource: 'http://localhost:3000/rs/sales',
  namespace: 'sales',
} as const;

export async function ensureFixtureClients(prisma: PrismaProvider): Promise<void> {
  // The old seed registered dummy clients owning the hr/sales namespaces.
  // Those clients are gone from the seed, but a long-lived dev database can
  // still hold them — and serviceNamespace is @unique, so they would block
  // the fixture clients below.
  await prisma.oidcClient.deleteMany({ where: { clientId: { in: ['hr-portal', 'sales-portal'] } } });

  await prisma.oidcClient.upsert({
    where: { clientId: HR_CLIENT.clientId },
    update: {
      clientName: 'E2E HR Client',
      redirectUris: JSON.stringify([HR_CLIENT.callback, HR_CLIENT.redirect]),
      postLogoutRedirectUris: JSON.stringify([HR_CLIENT.postLogoutRedirect]),
      serviceNamespace: HR_CLIENT.namespace,
    },
    create: {
      clientId: HR_CLIENT.clientId,
      clientName: 'E2E HR Client',
      clientSecret: HR_CLIENT.clientSecret,
      redirectUris: JSON.stringify([HR_CLIENT.callback, HR_CLIENT.redirect]),
      postLogoutRedirectUris: JSON.stringify([HR_CLIENT.postLogoutRedirect]),
      serviceNamespace: HR_CLIENT.namespace,
    },
  });

  await prisma.oidcClient.upsert({
    where: { clientId: SALES_CLIENT.clientId },
    update: {
      clientName: 'E2E Sales Client',
      redirectUris: JSON.stringify([SALES_CLIENT.redirect]),
      postLogoutRedirectUris: JSON.stringify([SALES_CLIENT.postLogoutRedirect]),
      serviceNamespace: SALES_CLIENT.namespace,
    },
    create: {
      clientId: SALES_CLIENT.clientId,
      clientName: 'E2E Sales Client',
      clientSecret: SALES_CLIENT.clientSecret,
      redirectUris: JSON.stringify([SALES_CLIENT.redirect]),
      postLogoutRedirectUris: JSON.stringify([SALES_CLIENT.postLogoutRedirect]),
      serviceNamespace: SALES_CLIENT.namespace,
    },
  });
}
