import { NextResponse } from 'next/server';
import { publishCatalog, HR_CATALOG } from '@/catalog-publisher';

/**
 * POST /api/catalog/publish — declare this service's claim catalog to the
 * IdP over the broker (iam.claims.catalog.sync). This is what used to be
 * static seed data: the service now says, at the press of a button, "these
 * are the claims I gate on" — and the IdP's reconciliation can retire keys
 * the service stops declaring.
 *
 * Reconciliation note: a catalog sync declares the service's WHOLE catalog;
 * keys the portal previously declared (source 'broker') but no longer lists
 * are retired by the IdP. Admin/e2e-registered rows in the hr namespace are
 * never touched (only broker-source rows are reconcilable).
 */
export async function POST() {
  try {
    const result = await publishCatalog();
    return NextResponse.json({
      published: result.declared.length,
      claims: result.declared,
      broker: result.brokerUrl.replace(/:[^:@/]*@/, ':***@'),
    });
  } catch (err) {
    // RabbitMQ down/unreachable is the expected dev failure — surface it as
    // a hint instead of a bare 500 so the button's result line is useful.
    return NextResponse.json(
      { error: `broker unreachable (${(err as Error).message}) — is RabbitMQ up? compose.dev.yml exposes amqp://localhost:5672` },
      { status: 502 },
    );
  }
}

/** GET — the catalog this portal would declare (dry-run view for the UI). */
export async function GET() {
  return NextResponse.json({ claims: HR_CATALOG.map((c) => `hr.${c.claim.replace('/', '.')}`) });
}
