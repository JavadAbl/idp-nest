import { NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { currentSession } from '@/session';

/** Who am I: identity + claims[] + sid from the verified access token. */
export async function GET() {
  const session = await currentSession(loadConfig());
  if (!session) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }
  return NextResponse.json({
    sub: session.sub,
    username: session.username,
    claims: session.claims,
    sid: session.sid,
  });
}
