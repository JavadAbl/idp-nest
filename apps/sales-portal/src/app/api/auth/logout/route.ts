import { NextResponse } from 'next/server';
import { SESSION_COOKIE } from '@/session';

/** Logout: drop the cookie (client-side session store entry goes stale). */
export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
