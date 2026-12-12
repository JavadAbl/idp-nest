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
import { NamespaceService } from '#modules/claims/services/namespace.service.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { renderLoginPage } from '../views/login-page.js';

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
 *
 * NAMESPACE GATE: a user may only log in to a client whose serviceNamespace
 * they hold a membership row for (docs/06). Enforced in TWO places — the
 * credential submit and the silent SSO approval — so removing a namespace
 * revokes both fresh logins AND the returning-session fast path.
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
    private readonly namespaces: NamespaceService,
    private readonly prisma: PrismaProvider,
  ) {}

  /**
   * The namespace gate: does `accountId` hold the namespace of the client
   * this interaction is for? Null when the interaction has no client (it
   * always does in practice — every interaction is client-initiated).
   */
  private async namespaceGate(
    interaction: Interaction,
    accountId: string,
  ): Promise<{ ok: true } | { ok: false; reason: 'no-client' | 'not-a-member' }> {
    const clientId = interaction.params?.client_id as string | undefined;
    if (!clientId) return { ok: false, reason: 'no-client' };
    const client = await this.prisma.oidcClient.findUnique({
      where: { clientId },
      select: { serviceNamespace: true },
    });
    if (!client) return { ok: false, reason: 'no-client' };
    const member = await this.namespaces.isMember(accountId, client.serviceNamespace);
    return member ? { ok: true } : { ok: false, reason: 'not-a-member' };
  }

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

    res.type('html').status(200).send(renderLoginPage({ uid, error: null, step: null }));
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
      res.status(200).send(renderLoginPage({ uid, error: 'نام کاربری و رمز عبور الزامی است.', step: null }));
      return;
    }

    // Locked out? Reject BEFORE any credential verification (docs/08: a
    // locked account must not feed lockout counters to the AD domain).
    try {
      await this.throttle.assertAllowed(username, ip);
    } catch (err) {
      // The throttle throws English messages with a seconds countdown; the
      // login page is Persian, so re-render the same fact for the user.
      const seconds = /(\d+)\s*s\b/.exec(String((err as { message?: string }).message))?.[1];
      const faError = seconds
        ? `تلاش‌های ناموفق زیاد بود؛ ${seconds} ثانیه دیگر دوباره امتحان کنید.`
        : 'تلاش‌های ناموفق زیاد بود؛ کمی صبر کنید و دوباره امتحان کنید.';
      res.status((err as { status: number }).status ?? 423).send(
        renderLoginPage({ uid, error: faError, step: null }),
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
      res.status(200).send(renderLoginPage({ uid, error: 'نام کاربری یا رمز عبور اشتباه است.', step: null }));
      return;
    }

    await this.throttle.recordSuccess(username, ip);

    // Namespace gate (docs/06): credentials are valid, but is this user a
    // member of THIS client's namespace? Checked AFTER verification on
    // purpose — the error must not leak whether the account exists, and the
    // throttle counters stay about credentials only.
    const gate = await this.namespaceGate(
      (await this.guardInteraction(uid, res)) as Interaction,
      login.user.id,
    );
    if (!gate.ok && gate.reason === 'not-a-member') {
      void this.securityEvents.record({
        type: 'login_failed',
        userId: login.user.id,
        username,
        ip,
        detail: { reason: 'namespace membership missing', clientId: String((await this.provider.Interaction.find(uid))?.params?.client_id ?? '') },
      });
      res.status(200).send(
        renderLoginPage({
          uid,
          error: 'حساب شما به این سامانه دسترسی ندارد — با پشتیبانی تماس بگیرید.',
          step: null,
        }),
      );
      return;
    }

    if (login.mustChangePassword) {
      // Forced first-login change (local users only).
      res.status(200).send(renderLoginPage({ uid, error: null, step: { userId: login.user.id } }));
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
      res.status(200).send(renderLoginPage({ uid, error: 'تکرار رمز عبور با رمز جدید یکسان نیست.', step: null }));
      return;
    }
    if (password.length < 10) {
      res.status(200).send(renderLoginPage({ uid, error: 'رمز عبور جدید باید حداقل ۱۰ کاراکتر باشد.', step: null }));
      return;
    }

    // The membership can have been revoked between the login submit and this
    // step — the gate applies here too, or a half-finished interaction would
    // let a just-removed user set a password and land a session.
    const interaction = await this.provider.Interaction.find(uid).catch(() => undefined);
    if (interaction) {
      const gate = await this.namespaceGate(interaction, userId);
      if (!gate.ok && gate.reason === 'not-a-member') {
        res.status(200).send(
          renderLoginPage({
            uid,
            error: 'حساب شما به این سامانه دسترسی ندارد — با پشتیبانی تماس بگیرید.',
            step: null,
          }),
        );
        return;
      }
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
   * The namespace gate applies HERE TOO: a returning session must not
   * bypass the membership check — removing a user's namespace must lock
   * them out of that client on the very next authorization, not just on
   * the next password prompt.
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

    // Namespace gate for the silent path (see method doc).
    const gate = await this.namespaceGate(interaction, snapshot.accountId);
    if (!gate.ok && gate.reason === 'not-a-member') return null;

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
}
