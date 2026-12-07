import { NextRequest, NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { endSessionUrl } from '@/oidc';
import { SESSION_COOKIE, clearSession } from '@/session';

/**
 * Logout, in two steps.
 *
 * 1. Drop THIS app's session — cookie and stored token set.
 * 2. Hand the browser to the IdP's end_session endpoint.
 *
 * Step 2 is the one that matters for SSO: the IdP holds the single sign-on
 * session, and deleting only our cookie leaves it intact. The user then sees
 * "Sign in with SSO", clicks it, and is silently signed straight back in as
 * the same person — indistinguishable from a broken logout.
 *
 * This is a browser navigation, not an API call: the page must navigate here
 * (window.location), otherwise fetch() would swallow the redirect chain.
 */
function logoutResponse(req: NextRequest) {
  const cfg = loadConfig();
  const state = req.cookies.get(SESSION_COOKIE)?.value;
  if (state) clearSession(state);

  // 303, not Next's 307 default: 307 preserves the method, so a POST logout
  // would re-POST to end_session (which only accepts GET) and fail. 303 says
  // "now GET this other URL", which is what a logout redirect means.
  const res = NextResponse.redirect(endSessionUrl(cfg), 303);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}

export async function GET(req: NextRequest) {
  return logoutResponse(req);
}

export async function POST(req: NextRequest) {
  return logoutResponse(req);
}
