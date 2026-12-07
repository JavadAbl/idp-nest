import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  Res,
  Req,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Inject } from '@nestjs/common';
import type { Interaction, Provider } from 'oidc-provider';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { IdentityResolverService } from '../services/identity-resolver.service.js';
import { LoginThrottleService } from '#modules/security/services/login-throttle.service.js';
import { SecurityEventService } from '#modules/security/services/security-event.service.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';

/**
 * The single login page (docs/02 flow steps 3–5).
 *
 * oidc-provider redirects unauthenticated users to the interactions.url path
 * (/interaction/:uid) with a path-scoped cookie. This controller renders a
 * minimal server-side login form (plain HTML — no view engine dependency),
 * resolves the identity (AD | local), and finishes the interaction with
 * provider.interactionFinished(req, res, { login: { accountId } }) — oidc-provider
 * then issues the code and redirects back to the requesting service.
 *
 * Consent is never prompted (login-only interaction policy). Local users with
 * mustChangePw=true go through a forced password-change step first (docs/03).
 */
@Controller('interaction')
export class LoginInteractionController {
  private readonly logger = new Logger(LoginInteractionController.name);

  constructor(
    @Inject(OIDC_PROVIDER) private readonly provider: Provider,
    private readonly resolver: IdentityResolverService,
    private readonly usersService: UsersServiceContract,
    private readonly throttle: LoginThrottleService,
    private readonly securityEvents: SecurityEventService,
  ) {}

  @Get(':uid')
  async loginForm(@Param('uid') uid: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const interaction = await this.guardInteraction(uid, res);

    // SSO. Clients that want offline_access must send prompt=consent, which
    // makes oidc-provider raise the consent prompt on EVERY authorization —
    // so a returning user with a live IdP session would be sent to this form
    // again just to approve scopes we never show a UI for. When the session
    // is already authenticated and only consent is outstanding, approve it
    // silently; the user only types a password when login is really required
    // (first client, prompt=login, max_age elapsed, session revoked).
    const accountId = await this.ssoAccountFor(interaction);
    if (accountId) {
      await this.finishLogin(req, res, accountId, 'sso');
      return;
    }

    res.type('html').status(200).send(this.page(uid, null, null));
  }

  @Post(':uid')
  @HttpCode(HttpStatus.OK)
  async loginSubmit(
    @Param('uid') uid: string,
    @Body() body: { username?: string; password?: string },
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.guardInteraction(uid, res);
    const { username, password } = body;
    const ip = req.ip;

    if (!username || !password) {
      res.status(200).send(this.page(uid, 'Username and password are required.', null));
      return;
    }

    // Locked out? Reject BEFORE any credential verification (docs/08: a
    // locked account must not feed lockout counters to the AD domain).
    try {
      await this.throttle.assertAllowed(username, ip);
    } catch (err) {
      res.status((err as { status: number }).status ?? 423).send(
        this.page(uid, (err as { message?: string }).message ?? 'Too many attempts.', null),
      );
      return;
    }

    let login: Awaited<ReturnType<IdentityResolverService['authenticate']>>;
    try {
      login = await this.resolver.authenticate(username, password);
    } catch (err) {
      this.logger.error(`login failed for ${username}: ${String(err)}`);
      // Wrong credentials / disabled account — same message for both (docs/08).
      await this.throttle.recordFailure(username, ip);
      res.status(200).send(this.page(uid, 'Invalid username or password.', null));
      return;
    }

    await this.throttle.recordSuccess(username, ip);

    if (login.mustChangePassword) {
      // Forced first-login change (local users only).
      res.status(200).send(this.page(uid, null, { userId: login.user.id }));
      return;
    }

    await this.finishLogin(req, res, login.user.id);
  }

  @Post(':uid/password')
  async changePassword(
    @Param('uid') uid: string,
    @Body() body: { userId?: string; password?: string; confirm?: string },
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.guardInteraction(uid, res);
    const { userId, password, confirm } = body;

    if (!userId || !password || password !== confirm) {
      res.status(200).send(this.page(uid, 'Passwords do not match.', null));
      return;
    }
    if (password.length < 10) {
      res.status(200).send(this.page(uid, 'New password must be at least 10 characters.', null));
      return;
    }

    await this.usersService.userChangeLocalPassword(userId, password, false);
    await this.finishLogin(req, res, userId);
  }

  // ─── helpers ───────────────────────────────────────────────

  private async guardInteraction(uid: string, res: Response): Promise<Interaction> {
    const interaction = await this.provider.Interaction.find(uid).catch(() => undefined);
    if (!interaction) {
      res.status(404).send('interaction not found or expired');
      throw new NotFoundException();
    }
    return interaction;
  }

  /**
   * The account a silent SSO approval may proceed for, or null when the user
   * must see the login form.
   *
   * The interaction already carries the browser's authenticated session (the
   * provider snapshots `session` when it starts the interaction), and
   * `prompt.name === 'consent'` means every LOGIN check passed: session
   * present, no prompt=login, no max_age expiry, id_token_hint matching. So
   * consent is all that is left. We still re-check the session ourselves —
   * the snapshot can outlive a revocation by a few seconds — and confirm the
   * user is still active, because a disabled account must not get new tokens
   * just because its session row is still around.
   *
   * Only `consent_prompt` is auto-approved: that reason means "nobody has
   * approved these scopes yet", which for an internal IdP with no consent UI
   * is always the case. Any OTHER reason is a deliberate security prompt
   * (e.g. `native_client_prompt` for native clients) and must show the form.
   */
  private async ssoAccountFor(interaction: Interaction): Promise<string | null> {
    const snapshot = interaction.session;
    if (!snapshot?.accountId || !snapshot.uid) return null;

    const prompt = interaction.prompt;
    if (prompt?.name !== 'consent') return null;
    const reasons = prompt.reasons ?? [];
    if (reasons.length === 0 || reasons.some((r) => r !== 'consent_prompt')) return null;

    const session = await this.provider.Session.findByUid(snapshot.uid).catch(() => undefined);
    if (!session || session.accountId !== snapshot.accountId) return null;

    const user = await this.usersService.userGetById(snapshot.accountId).catch(() => null);
    if (!user || user.status !== 'active') return null;

    return snapshot.accountId;
  }

  private async finishLogin(
    req: Request,
    res: Response,
    accountId: string,
    mode: 'credentials' | 'sso' = 'credentials',
  ): Promise<void> {
    void this.securityEvents.record({
      type: 'login_succeeded',
      userId: accountId,
      ip: req.ip,
      detail: { userAgent: req.headers['user-agent'] ?? null, ...(mode === 'sso' ? { sso: true } : {}) },
    });

    // With the consent prompt removed (internal IdP), the login interaction
    // must itself save a Grant carrying the requested OIDC + resource scopes —
    // normally done by the consent step. Without it the authorization fails
    // with "no scope was granted" (lib/actions/authorization/interactions.js).
    const interaction = await this.provider.interactionDetails(req, res);
    const {
      prompt: { details },
      params,
    } = interaction;

    const grant = new this.provider.Grant({
      accountId,
      clientId: params.client_id as string,
    });

    // Grant the full requested OIDC scope (openid profile email offline_access…).
    // NB: params.scope is a Set<string> in oidc-provider v9.
    const requestedScope = params.scope instanceof Set ? [...params.scope].join(' ') : (params.scope as string);
    grant.addOIDCScope(requestedScope ?? 'openid');

    if (details.missingOIDCClaims) {
      grant.addOIDCClaims(details.missingOIDCClaims as string[]);
    }
    // Resource scopes from the resource indicator(s) in the request. Fall
    // back to the full requested OIDC scope for the resource: the access
    // token's `scope` is the grant's RESOURCE scope filtered by the resource
    // server's declared scopes (grant_authorization.js:52), and a literal
    // 'openid' here silently reduces the token's `scope` to just openid — so
    // a standard client library, which checks the granted scope to decide
    // whether it received offline_access, discards the refresh token.
    const resource = (params.resource as string | string[] | undefined) ?? undefined;
    const resources = Array.isArray(resource) ? resource : resource ? [resource] : [];
    const missingResourceScopes = (details.missingResourceScopes ?? {}) as Record<string, string[]>;
    for (const indicator of resources) {
      const scopes = missingResourceScopes[indicator]?.join(' ') ?? requestedScope ?? 'openid';
      grant.addResourceScope(indicator, scopes);
    }

    await grant.save();

    await this.provider.interactionFinished(
      req,
      res,
      { login: { accountId }, consent: { grantId: grant.jti } },
      { mergeWithLastSubmission: false },
    );
  }

  /** Minimal login page. `step` present ⇒ the must-change-password form. */
  private page(uid: string, error: string | null, step: { userId: string } | null): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const action = step ? `/interaction/${encodeURIComponent(uid)}/password` : `/interaction/${encodeURIComponent(uid)}`;

    const form = step
      ? `
        <input type="hidden" name="userId" value="${esc(step.userId)}" />
        <label>New password<input type="password" name="password" autocomplete="new-password" required minlength="10" /></label>
        <label>Confirm password<input type="password" name="confirm" autocomplete="new-password" required minlength="10" /></label>`
      : `
        <label>Username<input type="text" name="username" autocomplete="username" autofocus required /></label>
        <label>Password<input type="password" name="password" autocomplete="current-password" required /></label>`;

    const heading = step ? 'Choose a new password' : 'Sign in';
    const notice = step ? '<p class="notice">First sign-in with an admin-created password. Set your own password to continue.</p>' : '';

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sign in — SSO</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #f4f5f7; }
  .card { background: #fff; border: 1px solid #e2e4e9; border-radius: 12px; padding: 2rem; width: min(92vw, 380px); box-shadow: 0 8px 30px rgba(20,24,40,.08); }
  h1 { font-size: 1.3rem; margin: 0 0 1rem; }
  label { display: block; font-size: .85rem; margin: .8rem 0 .25rem; color: #3c4049; }
  input { width: 100%; box-sizing: border-box; padding: .55rem .7rem; border: 1px solid #c9ccd4; border-radius: 8px; font-size: 1rem; }
  button { margin-top: 1.2rem; width: 100%; padding: .65rem; border: 0; border-radius: 8px; background: #1f6feb; color: #fff; font-size: 1rem; cursor: pointer; }
  button:hover { background: #1a5fd0; }
  .error { color: #b42318; background: #fef3f2; border: 1px solid #fecdca; border-radius: 8px; padding: .6rem .8rem; font-size: .9rem; }
  .notice { color: #175cd3; background: #eff8ff; border: 1px solid #b2ddff; border-radius: 8px; padding: .6rem .8rem; font-size: .9rem; }
  @media (prefers-color-scheme: dark) { body { background:#14161a; } .card { background:#1c1f26; border-color:#2a2e38; } label { color:#a8adb8; } input { background:#14161a; color:#e6e8ec; border-color:#3a3f4c; } }
</style>
</head>
<body>
  <main class="card">
    <h1>${heading}</h1>
    ${notice}
    ${error ? `<p class="error">${esc(error)}</p>` : ''}
    <form method="post" action="${esc(action)}">${form}
      <button type="submit">${step ? 'Save and continue' : 'Sign in'}</button>
    </form>
  </main>
</body>
</html>`;
  }
}
