/**
 * The branded logout page (docs/02) — the /oidc/session/end dialog and the
 * post-logout success page, styled as the v4 login's twin.
 *
 * Why these pages exist: oidc-provider's default RP-initiated logout dialog
 * is an unstyled Roboto card ("Do you want to sign-out from …?") that looks
 * nothing like the IdP's brand. The factory replaces both render hooks
 * (features.rpInitiatedLogout.logoutSource / postLogoutSuccessSource) with
 * these views, so the whole sign-out flow — confirm and done — happens
 * inside the same animated scene the user logged in from: drifting sky
 * blobs, perspective grid floor, ambient motes, and the 3D gyroscopic
 * vault with the brand logo in its core.
 *
 * Contract notes (oidc-provider v9 end_session.js):
 * - logoutSource(ctx, formHtml): the provider hands us a ready-made
 *   <form id="op.logoutForm"> with the hidden xsrf input and the
 *   action URL — it MUST be embedded verbatim; the e2e suite greps the
 *   xsrf value out of our page and posts it back to /session/end/confirm.
 * - The two buttons submit that form: "yes" carries name="logout"
 *   value="yes" (full IdP sign-out), the other submits without it
 *   (stay signed in — only that client's grant is dropped). The stay
 *   button only exists in the 'choice' logout mode; the default 'all-apps'
 *   mode renders a single unconditional action (auto-submitted when a
 *   valid id_token_hint is present).
 * - postLogoutSuccessSource(ctx): rendered only when no
 *   post_logout_redirect_uri was registered/approved; a farewell panel
 *   on the same scene. With a registered post-logout URI the user is
 *   redirected instead and never sees it.
 * - The pages reuse the login's progressive-enhancement script
 *   (branding/login-page.js — vault hover speed-up + ambient motes):
 *   same-origin, allowed by helmet's script-src 'self', harmless on a
 *   page without those elements' inputs (the script no-ops gracefully).
 * - The confirm form must work with JS disabled: the buttons are plain
 *   <button type="submit" form="op.logoutForm"> — the HTML form
 *   attribute does the wiring, no script involved.
 */

import { brandingUrl } from '../branding-assets.js';

/** Brand palette — sampled from the logo asset (mirrors login-page.ts). */
const BRAND = {
  teal: '#00b7bd',
  tealDark: '#00848a',
  tealDeep: '#06666b',
  crimson: '#b9233c',
};

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The shared animated scene + page chrome, minus the band's form column. */
function renderShell(opts: {
  title: string;
  body: string;
}): string {
  const { title, body } = opts;
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="dark" />
<title>${esc(title)} — آتیه‌سازان امید نسل امروز</title>
<link rel="icon" type="image/png" href="${brandingUrl('logo')}" />
<script src="${brandingUrl('loginPageScript')}" defer></script>
<style>
  :root {
    --teal: ${BRAND.teal};
    --teal-dark: ${BRAND.tealDark};
    --teal-deep: ${BRAND.tealDeep};
    --crimson: ${BRAND.crimson};
    --bg-0: #081a20;
    --bg-1: #0e2b34;
    --bg-glow: #1c4f5e;
    --ink-on-light: #26313a;
    --muted: #9cc3cb;
    --muted-2: #8fb4bc;
    --muted-3: #6e929a;
    --line: #45656f;
    --field: #eef2f3;
  }
  @font-face {
    font-family: "Vazirmatn";
    src: url("${brandingUrl('vazirRegular')}") format("woff2");
    font-weight: 400;
    font-style: normal;
    font-display: swap;
  }
  @font-face {
    font-family: "Vazirmatn";
    src: url("${brandingUrl('vazirBold')}") format("woff2");
    font-weight: 700 800;
    font-style: normal;
    font-display: swap;
  }

  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    font-family: Vazirmatn, "Vazirmatn RD", "IRANSans", "Segoe UI", Tahoma, sans-serif;
    color: #f2f7f8;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 24px 88px;
    line-height: 1.7;
    overflow-x: hidden;
    position: relative;
    background: var(--bg-0);
  }

  /* ── the v2 scene, behind everything (same as the login page) ──── */

  .sky {
    position: fixed; inset: 0; z-index: -3; overflow: hidden;
    background: var(--bg-0);
  }
  .sky .blob { position: absolute; border-radius: 50%; filter: blur(90px); opacity: .5; }
  .sky .b1 {
    width: 60vmax; height: 60vmax; left: -18vmax; top: -22vmax;
    background: radial-gradient(circle at 35% 35%, #0f5a66 0%, transparent 68%);
    animation: blobDrift1 26s ease-in-out infinite alternate;
  }
  .sky .b2 {
    width: 52vmax; height: 52vmax; right: -16vmax; top: 8vmax;
    background: radial-gradient(circle at 60% 40%, #10535c 0%, transparent 66%);
    animation: blobDrift2 32s ease-in-out infinite alternate;
  }
  .sky .b3 {
    width: 44vmax; height: 44vmax; left: 28vmax; bottom: -24vmax;
    background: radial-gradient(circle at 50% 50%, #07333d 0%, transparent 70%);
    animation: blobDrift3 38s ease-in-out infinite alternate;
  }
  @keyframes blobDrift1 { from { transform: translate3d(0,0,0) scale(1); } to { transform: translate3d(6vmax, 4vmax, 0) scale(1.12); } }
  @keyframes blobDrift2 { from { transform: translate3d(0,0,0) scale(1.06); } to { transform: translate3d(-5vmax, 6vmax, 0) scale(.96); } }
  @keyframes blobDrift3 { from { transform: translate3d(0,0,0) scale(1); } to { transform: translate3d(-7vmax, -4vmax, 0) scale(1.1); } }

  .grid {
    position: fixed; z-index: -2; left: -20%; right: auto; bottom: -8%;
    width: 140%; height: 58%;
    transform: perspective(600px) rotateX(62deg);
    background:
      linear-gradient(rgba(0,183,189,.14) 1px, transparent 1px),
      linear-gradient(90deg, rgba(0,183,189,.14) 1px, transparent 1px);
    background-size: 54px 54px;
    mask-image: linear-gradient(to top, rgba(0,0,0,.7), transparent 78%);
    -webkit-mask-image: linear-gradient(to top, rgba(0,0,0,.7), transparent 78%);
    animation: gridSlide 3.2s linear infinite;
  }
  @keyframes gridSlide { from { background-position: 0 0, 0 0; } to { background-position: 0 54px, 0 0; } }

  :root { --vs: 260px; }
  .vault-stage {
    position: relative; z-index: 0;
    flex: none;
    width: var(--vs); height: var(--vs);
    perspective: 900px;
  }
  .vault {
    position: absolute; left: 0; top: 0;
    width: var(--vs); height: var(--vs);
    transform-style: preserve-3d;
    animation: vaultTilt 35s ease-in-out infinite alternate;
  }
  @keyframes vaultTilt {
    from { transform: rotateX(18deg) rotateY(-12deg); }
    to   { transform: rotateX(26deg) rotateY(14deg); }
  }
  .ring {
    position: absolute; inset: 0;
    border: 2px solid rgba(0, 183, 189, .5);
    border-radius: 18px;
    box-shadow: 0 0 24px rgba(0, 183, 189, .25), inset 0 0 24px rgba(0, 183, 189, .12);
    transition: border-color .35s ease, box-shadow .35s ease;
  }
  .vault-stage:hover .ring {
    border-color: rgba(120, 240, 244, .85);
    box-shadow: 0 0 38px rgba(0, 227, 232, .5), inset 0 0 30px rgba(0, 227, 232, .28);
  }
  .ring.r1 { animation: spinX 22s linear infinite; }
  .ring.r2 {
    border-color: rgba(156, 240, 244, .42);
    animation: spinY 32s linear infinite;
  }
  .ring.r3 {
    border-color: rgba(0, 148, 155, .55);
    animation: spinZ 42s linear infinite;
  }
  @keyframes spinX { from { transform: rotateX(0deg); } to { transform: rotateX(360deg); } }
  @keyframes spinY { from { transform: rotateY(0deg); } to { transform: rotateY(360deg); } }
  @keyframes spinZ { from { transform: rotateZ(0deg) scale3d(.72,.72,.72); } to { transform: rotateZ(360deg) scale3d(.72,.72,.72); } }

  .core {
    position: absolute; left: 50%; top: 50%;
    width: calc(var(--vs) * .52); height: calc(var(--vs) * .52);
    transform: translate(-50%, -50%);
    border-radius: 28px;
    background: radial-gradient(circle at 32% 28%, #10444c, #062229 78%);
    box-shadow: 0 0 44px rgba(0, 183, 189, .4), inset 0 0 18px rgba(0, 183, 189, .25);
    display: grid; place-items: center;
    animation: corePulse 9s ease-in-out infinite;
  }
  @keyframes corePulse {
    0%, 100% { box-shadow: 0 0 36px rgba(0,183,189,.34), inset 0 0 16px rgba(0,183,189,.22); transform: translate(-50%,-50%) scale(1); }
    50%      { box-shadow: 0 0 64px rgba(0,183,189,.55), inset 0 0 22px rgba(0,183,189,.34); transform: translate(-50%,-50%) scale(1.06); }
  }
  .core-plate {
    background: #f4f8f9;
    border-radius: 18px;
    padding: 12px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, .45);
    transition: box-shadow .35s ease, transform .35s ease;
  }
  .vault-stage:hover .core-plate {
    box-shadow: 0 8px 26px rgba(0, 227, 232, .35), 0 6px 18px rgba(0, 0, 0, .45);
    transform: scale(1.05);
  }
  .core-plate img { display: block; width: calc(var(--vs) * .38); height: auto; }

  .motes span {
    position: fixed; z-index: -1; border-radius: 50%;
    background: rgba(156, 240, 244, .75);
    box-shadow: 0 0 8px 1px rgba(0,227,232,.5);
    animation: moteFloat ease-in-out infinite alternate;
    pointer-events: none;
  }
  @keyframes moteFloat {
    from { transform: translate3d(0, 0, 0); opacity: .35; }
    to   { transform: translate3d(0, -26px, 0); opacity: 1; }
  }

  /* ── the band: vault · label · rule · panel ───────────────────── */

  .band {
    display: flex;
    align-items: center;
    gap: clamp(20px, 4vw, 48px);
    width: min(1080px, 100%);
    animation: bandIn .6s cubic-bezier(.2,.7,.2,1) both;
  }
  @keyframes bandIn {
    from { opacity: 0; transform: translateY(14px); }
    to { opacity: 1; transform: none; }
  }

  .logo-chip {
    display: none;
  }
  .logo-chip img { display: block; width: 168px; height: auto; }

  .rule {
    flex: none;
    width: 1px;
    height: clamp(72px, 12vw, 128px);
    background: var(--line);
  }

  .big-label {
    flex: none;
    margin: 0;
    font-size: clamp(1.9rem, 4.5vw, 2.7rem);
    font-weight: 400;
    color: var(--muted);
    letter-spacing: .02em;
    background: linear-gradient(92deg, var(--muted) 20%, rgba(0, 227, 232, .85) 90%);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .big-label .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  .panel-col {
    flex: 1 1 auto;
    min-width: 0;
    max-width: 560px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .headline {
    margin: 0;
    font-size: .98rem;
    color: var(--muted-2);
    font-weight: 400;
  }

  .panel {
    background: rgba(14, 43, 52, .72);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: clamp(20px, 4vw, 34px);
    box-shadow: 0 18px 44px rgba(0, 0, 0, .4), inset 0 1px 0 rgba(255, 255, 255, .06);
    backdrop-filter: blur(6px);
    display: flex;
    flex-direction: column;
    gap: 16px;
    animation: fieldIn .55s .3s cubic-bezier(.2,.7,.2,1) both;
  }
  @keyframes fieldIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }

  .panel h2 {
    margin: 0;
    font-size: 1.25rem;
    font-weight: 700;
    color: #f2f7f8;
  }
  .panel p {
    margin: 0;
    color: var(--muted-2);
    font-size: .95rem;
    line-height: 1.9;
  }
  .panel .client-name {
    color: #b8e0e3;
    font-weight: 700;
  }

  /* the sign-out actions — the teal family from the login's circular
     submit, as filled + outlined pill buttons. */
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    margin-top: 6px;
  }
  .btn {
    font-family: inherit;
    font-size: 1.02rem;
    font-weight: 700;
    border-radius: 12px;
    padding: 0 26px;
    height: 54px;
    min-width: 170px;
    cursor: pointer;
    transition: transform .15s, filter .18s, box-shadow .18s, background .18s;
  }
  .btn-yes {
    border: 0;
    background: linear-gradient(145deg, var(--teal) 0%, var(--teal-dark) 70%);
    color: #fff;
    box-shadow: 0 10px 26px rgba(0, 132, 138, .45), 0 3px 8px rgba(0, 0, 0, .4);
  }
  .btn-yes:hover { filter: brightness(1.08); box-shadow: 0 12px 30px rgba(0, 132, 138, .55), 0 3px 8px rgba(0, 0, 0, .4); }
  .btn-yes:active { transform: translateY(2px); }
  .btn-no {
    border: 1px solid var(--line);
    background: transparent;
    color: var(--muted-2);
  }
  .btn-no:hover { border-color: rgba(120, 240, 244, .6); color: #b8e0e3; background: rgba(0, 183, 189, .08); }
  .btn-no:active { transform: translateY(2px); }
  .btn:focus-visible { outline: 3px solid rgba(0, 183, 189, .6); outline-offset: 3px; }

  .aside {
    margin: 4px 0 0;
    max-width: 470px;
    color: #dcebec;
    font-size: .92rem;
    line-height: 1.9;
  }

  .foot {
    position: absolute;
    bottom: 26px;
    right: 0;
    left: 0;
    text-align: center;
    font-size: .8rem;
    color: var(--muted-3);
  }

  /* the provider's form is invisible layout-wise — it only carries the
     xsrf; the visible buttons reference it via the form="" attribute. */
  #op.logoutForm { display: none; }

  @media (max-width: 1240px) { :root { --vs: 210px; } }
  @media (max-width: 1000px) { :root { --vs: 170px; } }

  @media (max-width: 760px) {
    body { padding: 28px 20px 72px; align-items: flex-start; }
    .band { flex-direction: column; align-items: stretch; gap: 22px; width: min(480px, 100%); margin: auto 0; }
    .logo-chip {
      display: block;
      align-self: center;
      background: #f4f8f9;
      border-radius: 14px;
      padding: 10px 14px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, .35);
    }
    .logo-chip img { width: 138px; }
    .rule { display: none; }
    .big-label { display: none; }
    .headline { display: none; }
    .panel-col { max-width: none; }
    .actions { flex-direction: column; }
    .btn { width: 100%; }
    .vault-stage { display: none; }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
  }
</style>
</head>
<body>
  <div class="sky" aria-hidden="true">
    <div class="blob b1"></div>
    <div class="blob b2"></div>
    <div class="blob b3"></div>
  </div>
  <div class="grid" aria-hidden="true"></div>

  <div class="motes" aria-hidden="true"></div>

  ${body}
</body>
</html>`;
}

/**
 * The sign-out confirmation dialog (logoutSource). `formHtml` is the
 * provider's xsrf form — embedded verbatim; the buttons submit it via
 * form="op.logoutForm".
 *
 * Two layouts, selected by the admin console's `logout.mode` setting:
 * - 'all-apps' (default) — sign-out is unconditional, so the dialog offers
 *   only "yes". When the request carried a valid id_token_hint (autoSubmit),
 *   the same-origin logout-page.js auto-submits the form and the user only
 *   sees a brief "please wait" panel. Without id_token_hint (logout CSRF
 *   risk) the single button is shown and waits for a click.
 * - 'choice' — both buttons: "yes" (logout=yes, full sign-out) and "no"
 *   (stay signed in; the provider drops only this client's grant). This is
 *   oidc-provider's standard RP-initiated logout confirmation.
 */
export function renderLogoutConfirmPage(opts: {
  host: string;
  clientName: string | null;
  formHtml: string;
  mode?: 'choice' | 'all-apps';
  autoSubmit?: boolean;
}): string {
  const { host, clientName, formHtml, mode = 'all-apps', autoSubmit = false } = opts;
  const label = 'خروج';
  const heading = 'خروج از حساب کاربری';
  const fromLine = clientName
    ? `برای پایان نشست خود در <span class="client-name">${esc(clientName)}</span>، دکمهٔ زیر را بزنید.`
    : 'برای پایان نشست خود، دکمهٔ زیر را بزنید.';
  const allApps = mode === 'all-apps';
  const aside =
    'با تأیید خروج، نه فقط از این سامانه بلکه از همهٔ سامانه‌هایی که با همین حساب وارد شده‌اید خارج می‌شوید.';
  const autoScript = allApps && autoSubmit
    ? `<script src="${brandingUrl('logoutPageScript')}" defer></script>`
    : '';
  const panelText = allApps
    ? (autoSubmit
        ? 'لطفاً صبر کنید — در حال خروج از همهٔ سامانه‌ها…'
        : clientName
          ? `برای خروج از همهٔ سامانه‌ها (از جمله <span class="client-name">${esc(clientName)}</span>)، دکمهٔ زیر را بزنید.`
          : 'برای خروج از همهٔ سامانه‌ها، دکمهٔ زیر را بزنید.')
    : fromLine;
  const actions = allApps
    ? `<div class="actions">
          <button class="btn btn-yes" type="submit" form="op.logoutForm" name="logout" value="yes">
            خروج از همهٔ سامانه‌ها
          </button>
        </div>`
    : `<div class="actions">
          <button class="btn btn-yes" type="submit" form="op.logoutForm" name="logout" value="yes">
            بله، خارج شوید
          </button>
          <button class="btn btn-no" type="submit" form="op.logoutForm">
            خیر، وارد بمانید
          </button>
        </div>`;

  const body = `<main class="band">
    <div class="vault-stage" aria-hidden="true">
      <div class="vault">
        <div class="ring r1"></div>
        <div class="ring r2"></div>
        <div class="ring r3"></div>
        <div class="core">
          <div class="core-plate">
            <img src="${brandingUrl('logo')}" alt="آتیه‌سازان امید نسل امروز" width="540" height="175" />
          </div>
        </div>
      </div>
    </div>
    <div class="logo-chip">
      <img src="${brandingUrl('logo')}" alt="آتیه‌سازان امید نسل امروز" width="540" height="175" />
    </div>
    <h1 class="big-label">${esc(label)}<span class="visually-hidden"> — ${esc(heading)}</span></h1>
    <span class="rule" aria-hidden="true"></span>

    <section class="panel-col">
      <h2 class="headline">${esc(heading)}</h2>

      <div class="panel">
        <p>${panelText}</p>
        ${autoSubmit ? '' : `<p>آیا می‌خواهید از <span class="client-name">${esc(host)}</span> خارج شوید؟</p>`}
        ${formHtml}
        ${actions}
      </div>

      <p class="aside">${esc(aside)}</p>
    </section>
  </main>

  <p class="foot">سامانه احراز هویت متمرکز سازمان — آتیه‌سازان امید نسل امروز</p>
  ${autoScript}`;

  return renderShell({ title: 'خروج', body });
}

/**
 * The post-logout page (postLogoutSuccessSource) — shown when no registered
 * post_logout_redirect_uri took the user back to a client.
 *
 * The provider lands BOTH confirm buttons on this route; the branches are
 * told apart by the query string it builds (end_session.js redirectUri):
 * the STAY branch ("no") forwards client_id (forwardClientId is true only
 * when the form posted without logout=yes), the full sign-out branch does
 * not. So `canceled` is exactly "client_id is present on the success page"
 * — see the factory's postLogoutSuccessSource hook.
 */
export function renderLogoutDonePage(opts: {
  clientName: string | null;
  canceled: boolean;
}): string {
  const { clientName, canceled } = opts;
  const label = 'خروج';

  // The stay branch keeps the IdP session alive and only drops the
  // requesting client's grant — a "nothing happened" reassurance, not a
  // farewell. The full sign-out branch ends the whole IdP session.
  const heading = canceled ? 'از خروج منصرف شدید' : 'خروج با موفقیت انجام شد';
  const fromLine = canceled
    ? clientName
      ? `نشست شما در <span class="client-name">${esc(clientName)}</span> دست نخورده باقی مانده است.`
      : 'نشست شما دست نخورده باقی مانده است.'
    : clientName
      ? `نشست شما در <span class="client-name">${esc(clientName)}</span> با موفقیت پایان یافت.`
      : 'نشست شما با موفقیت پایان یافت.';
  const bodyLine = canceled
    ? 'شما همچنان وارد حساب خود هستید و می‌توانید بدون ورود مجدد به سامانه‌ها برگردید.'
    : 'با خیال راحت بروید — نشست شما بسته شد و مرورگر شما دیگر به هیچ سامانه‌ای اعتبار ندارد.';
  const aside = canceled
    ? 'اگر بعداً خواستید خارج شوید، از منوی سامانهٔ موردنظر گزینهٔ خروج را انتخاب کنید.'
    : 'برای بازگشت به هر سامانه‌ای، کافی است دوباره وارد شوید — همهٔ سامانه‌ها شما را با همان حساب پیشین می‌شناسند.';
  const backLabel = canceled ? 'بازگشت به سامانه‌ها' : 'بازگشت به صفحهٔ ورود';

  const body = `<main class="band">
    <div class="vault-stage" aria-hidden="true">
      <div class="vault">
        <div class="ring r1"></div>
        <div class="ring r2"></div>
        <div class="ring r3"></div>
        <div class="core">
          <div class="core-plate">
            <img src="${brandingUrl('logo')}" alt="آتیه‌سازان امید نسل امروز" width="540" height="175" />
          </div>
        </div>
      </div>
    </div>
    <div class="logo-chip">
      <img src="${brandingUrl('logo')}" alt="آتیه‌سازان امید نسل امروز" width="540" height="175" />
    </div>
    <h1 class="big-label">${esc(label)}<span class="visually-hidden"> — ${esc(heading)}</span></h1>
    <span class="rule" aria-hidden="true"></span>

    <section class="panel-col">
      <h2 class="headline">${esc(heading)}</h2>

      <div class="panel">
        <p>${fromLine}</p>
        <p>${bodyLine}</p>
        <div class="actions">
          <a class="btn btn-yes" href="/">${esc(backLabel)}</a>
        </div>
      </div>

      <p class="aside">${esc(aside)}</p>
    </section>
  </main>

  <p class="foot">سامانه احراز هویت متمرکز سازمان — آتیه‌سازان امید نسل امروز</p>`;

  return renderShell({ title: canceled ? 'خروج لغو شد' : 'خروج انجام شد', body });
}
