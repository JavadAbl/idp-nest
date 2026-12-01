import { NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { currentSession, hasClaim } from '@/session';

/**
 * Shared enforcement for the dummy business routes — the Next.js analogue
 * of @RequireClaim: 401 without a session, 403 without the claim.
 */
export async function requireClaim(claim: string) {
  const session = await currentSession(loadConfig());
  if (!session) {
    return { error: NextResponse.json({ error: 'unauthenticated' }, { status: 401 }) };
  }
  if (!hasClaim(session.claims, claim)) {
    return {
      error: NextResponse.json({ error: 'insufficient_claims', required: claim, claims: session.claims }, { status: 403 }),
    };
  }
  return { session };
}
