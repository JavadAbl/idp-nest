/**
 * The branded SSO login page (docs/02 steps 3–5) — آتیه‌سازان امید نسل امروز,
 * an insurance-assessment company. Server-rendered plain HTML (no view engine),
 * RTL Persian, brand colors sampled from the logo (teal #00b7bd accent,
 * charcoal #474646 wordmark, a touch of the logo's crimson #b9233c).
 *
 * Design notes:
 * - RTL layout, Vazirmatn webfont (self-host fallback chain → system fonts):
 *   Persian glyphs in system-ui stacks degrade badly on Windows/Linux.
 * - Animations are CSS-only (fade/slide-in card, shimmer on the button,
 *   drawing underline for the title, floating shield on the brand panel);
 *   all gated behind @media (prefers-reduced-motion) — a11y requirement.
 * - The form contract is unchanged: POST /interaction/:uid with
 *   username/password (and /password for the must-change-password step) —
 *   e2e suites assert on name="password" and the SSO auto-approve flow.
 * - Zero JavaScript: the password visibility toggle is a CSS checkbox
 *   pattern (helmet's default CSP blocks inline scripts), and autofocus is
 *   the HTML attribute. Login works with JS fully disabled.
 */

import { brandingUrl } from '../branding-assets.js';

/** Brand palette — sampled from the logo asset. */
const BRAND = {
  teal: '#00b7bd',
  tealDark: '#00848a',
  tealDeep: '#06666b',
  charcoal: '#474646',
  crimson: '#b9233c',
  paper: '#f6f9fa',
};

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The full HTML page. `step` present ⇒ the must-change-password form. */
export function renderLoginPage(opts: {
  uid: string;
  error: string | null;
  step: { userId: string } | null;
}): string {
  const { uid, error, step } = opts;
  const action = step
    ? `/interaction/${encodeURIComponent(uid)}/password`
    : `/interaction/${encodeURIComponent(uid)}`;

  const fields = step
    ? `
        <input type="hidden" name="userId" value="${esc(step.userId)}" />
        <div class="field">
          <label for="password">رمز عبور جدید</label>
          <div class="input-wrap">
            <input type="checkbox" id="show-pw" class="pw-toggle" aria-label="نمایش رمز" tabindex="-1" />
            <input id="password" type="text" name="password" class="pw" autocomplete="new-password" required minlength="10" placeholder="حداقل ۱۰ کاراکتر" dir="ltr" />
            <label for="show-pw" class="eye" title="نمایش / پنهان‌سازی رمز">👁</label>
          </div>
        </div>
        <div class="field">
          <label for="confirm">تکرار رمز عبور</label>
          <div class="input-wrap">
            <input type="checkbox" id="show-confirm" class="pw-toggle" aria-label="نمایش رمز" tabindex="-1" />
            <input id="confirm" type="text" name="confirm" class="pw" autocomplete="new-password" required minlength="10" placeholder="تکرار رمز جدید" dir="ltr" />
            <label for="show-confirm" class="eye" title="نمایش / پنهان‌سازی رمز">👁</label>
          </div>
        </div>`
    : `
        <div class="field">
          <label for="username">نام کاربری</label>
          <div class="input-wrap">
            <svg class="input-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4.5 4.5 0 1 0-4.5-4.5A4.5 4.5 0 0 0 12 12Zm0 2.25c-3.4 0-9 1.7-9 5.06V21h18v-1.69C21 15.95 15.4 14.25 12 14.25Z"/></svg>
            <input id="username" type="text" name="username" autocomplete="username" autofocus required placeholder="نام کاربری خود را وارد کنید" dir="ltr" />
          </div>
        </div>
        <div class="field">
          <label for="password">رمز عبور</label>
          <div class="input-wrap">
            <input type="checkbox" id="show-pw" class="pw-toggle" aria-label="نمایش رمز" tabindex="-1" />
            <svg class="input-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8h-1V6a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2Zm-9-2a3 3 0 0 1 6 0v2H9Zm4 9.72V18h-2v-2.28a2 2 0 1 1 2 0Z"/></svg>
            <input id="password" type="text" name="password" class="pw" autocomplete="current-password" required placeholder="••••••••" dir="ltr" />
            <label for="show-pw" class="eye" title="نمایش / پنهان‌سازی رمز">👁</label>
          </div>
        </div>`;

  const heading = step ? 'تعیین رمز عبور جدید' : 'ورود به سامانه';
  const subheading = step
    ? 'برای ادامه، یک رمز عبور اختصاصی برای حساب خود تعیین کنید.'
    : 'برای ورود به سامانه‌های سازمان، با حساب کاربری خود وارد شوید.';
  const submitLabel = step ? 'ثبت و ادامه' : 'ورود';
  const notice = step
    ? '<p class="notice">ورود نخست با رمز موقت — رمز عبور خود را برای ادامه تعیین کنید.</p>'
    : '';

  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light" />
<title>ورود — آتیه‌سازان امید نسل امروز</title>
<link rel="icon" type="image/png" href="${brandingUrl('logo')}" />
<style>
  :root {
    --teal: ${BRAND.teal};
    --teal-dark: ${BRAND.tealDark};
    --teal-deep: ${BRAND.tealDeep};
    --charcoal: ${BRAND.charcoal};
    --crimson: ${BRAND.crimson};
    --paper: ${BRAND.paper};
    --ink: #232629;
    --ink-soft: #5c6166;
    --line: #dfe5e8;
    --card: #ffffff;
  }
  /* Self-hosted Vazirmatn (OFL, v33.003) — served by /branding/*.woff2 so the
     page renders Persian correctly even on an isolated network (no CDN).
     URLs carry a content hash (branding-assets.ts): the routes are cached
     immutable for a year, so an unversioned URL would pin old font bytes. */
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
    color: var(--ink);
    background:
      radial-gradient(1200px 600px at 85% -10%, rgba(0,183,189,.14), transparent 60%),
      radial-gradient(900px 500px at -10% 110%, rgba(0,132,138,.10), transparent 55%),
      var(--paper);
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 24px;
    line-height: 1.7;
  }

  /* faint animated grid — insurance = order/precision */
  body::before {
    content: "";
    position: fixed;
    inset: 0;
    background-image:
      linear-gradient(rgba(0,183,189,.05) 1px, transparent 1px),
      linear-gradient(90deg, rgba(0,183,189,.05) 1px, transparent 1px);
    background-size: 44px 44px;
    mask-image: radial-gradient(700px 420px at 50% 40%, #000 0%, transparent 75%);
    -webkit-mask-image: radial-gradient(700px 420px at 50% 40%, #000 0%, transparent 75%);
    animation: gridDrift 60s linear infinite;
    pointer-events: none;
  }
  @keyframes gridDrift { to { background-position: 44px 44px, 44px 44px; } }

  .shell {
    position: relative;
    width: min(960px, 100%);
    display: grid;
    grid-template-columns: 1.05fr 1fr;
    border-radius: 22px;
    overflow: hidden;
    box-shadow: 0 24px 70px rgba(6,102,107,.18), 0 4px 18px rgba(20,24,40,.06);
    background: var(--card);
    animation: cardIn .6s cubic-bezier(.2,.7,.2,1) both;
  }
  @keyframes cardIn {
    from { opacity: 0; transform: translateY(18px) scale(.985); }
    to { opacity: 1; transform: none; }
  }

  /* ── right side (RTL first): brand panel ── */
  .brand {
    position: relative;
    color: #fff;
    background:
      linear-gradient(160deg, var(--teal-deep) 0%, var(--teal-dark) 45%, var(--teal) 100%);
    padding: 40px 36px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    overflow: hidden;
  }
  /* concentric "protection rings" — subtle, slow */
  .brand::before, .brand::after {
    content: "";
    position: absolute;
    border-radius: 50%;
    border: 1.5px solid rgba(255,255,255,.16);
  }
  .brand::before { width: 420px; height: 420px; left: -160px; top: -140px; animation: ringPulse 7s ease-in-out infinite; }
  .brand::after  { width: 300px; height: 300px; right: -120px; bottom: -110px; animation: ringPulse 9s ease-in-out 1.2s infinite; }
  @keyframes ringPulse {
    0%, 100% { transform: scale(1); opacity: .8; }
    50% { transform: scale(1.07); opacity: .5; }
  }

  .brand .shield {
    width: 54px;
    height: 54px;
    border-radius: 16px;
    background: rgba(255,255,255,.14);
    display: grid;
    place-items: center;
    animation: floatY 5s ease-in-out infinite;
  }
  @keyframes floatY { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-7px); } }
  .brand .shield svg { width: 30px; height: 30px; fill: #fff; }

  .brand h2 {
    margin: 4px 0 0;
    font-size: 1.45rem;
    font-weight: 800;
    letter-spacing: -0.01em;
  }
  .brand .brand-tag {
    font-size: .88rem;
    color: rgba(255,255,255,.82);
    margin: 0 0 8px;
  }
  .brand .brand-title-underline {
    width: 64px; height: 4px; border-radius: 4px;
    background: linear-gradient(90deg, #ffd166, var(--crimson));
    animation: drawLine 1s .3s cubic-bezier(.2,.7,.2,1) both;
  }
  @keyframes drawLine { from { width: 0; } to { width: 64px; } }

  .brand ul { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
  .brand li {
    display: flex; gap: 10px; align-items: flex-start;
    font-size: .9rem; color: rgba(255,255,255,.92);
    animation: fadeUp .5s both;
  }
  .brand li:nth-child(1) { animation-delay: .25s; }
  .brand li:nth-child(2) { animation-delay: .40s; }
  .brand li:nth-child(3) { animation-delay: .55s; }
  .brand li svg { width: 18px; height: 18px; fill: #ffd166; flex: none; margin-top: 4px; }
  @keyframes fadeUp { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }

  .brand .foot {
    margin-top: auto;
    font-size: .78rem;
    color: rgba(255,255,255,.65);
  }

  /* ── left side: the form ── */
  .panel {
    padding: 40px 36px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    background: var(--card);
  }
  .logo-line { display: flex; align-items: center; gap: 14px; }
  .logo-line img {
    width: 172px; height: auto; display: block;
    animation: logoIn .7s .1s cubic-bezier(.2,.7,.2,1) both;
  }
  @keyframes logoIn { from { opacity: 0; transform: translateX(14px); } to { opacity: 1; transform: none; } }
  .logo-line .sep { width: 1px; height: 34px; background: var(--line); }
  .logo-line .org {
    font-size: .8rem; color: var(--ink-soft); line-height: 1.5;
    animation: logoIn .7s .18s cubic-bezier(.2,.7,.2,1) both;
  }

  h1 { margin: 0; font-size: 1.5rem; font-weight: 800; color: var(--charcoal); animation: fadeUp .5s .2s both; }
  .sub { margin: -6px 0 2px; font-size: .88rem; color: var(--ink-soft); animation: fadeUp .5s .26s both; }

  form { display: flex; flex-direction: column; gap: 14px; animation: fadeUp .5s .32s both; }

  .field { display: flex; flex-direction: column; gap: 6px; }
  .field label { font-size: .84rem; font-weight: 600; color: var(--charcoal); }
  .input-wrap { position: relative; display: flex; align-items: center; }
  .input-icon {
    position: absolute; inset-inline-start: 12px; width: 19px; height: 19px;
    fill: #9aa4aa; pointer-events: none;
    transition: fill .18s;
  }
  .input-wrap input {
    width: 100%;
    padding: .72rem 2.9rem .72rem .9rem;
    border: 1.5px solid var(--line);
    border-radius: 12px;
    font-size: .95rem;
    font-family: inherit;
    color: var(--ink);
    background: #fbfdfe;
    transition: border-color .18s, box-shadow .18s, background .18s;
  }
  /* RTL text but latin creds: keep inputs visually anchored */
  .input-wrap input[dir="ltr"] { text-align: left; padding-inline-start: 2.9rem; padding-inline-end: 2.6rem; }
  .input-wrap input::placeholder { color: #a9b3b9; }
  .input-wrap input:focus {
    outline: none;
    border-color: var(--teal);
    background: #fff;
    box-shadow: 0 0 0 4px rgba(0,183,189,.15);
  }
  .input-wrap:focus-within .input-icon { fill: var(--teal); }

  /* CSP-safe password visibility (helmet's default script-src 'self' blocks
     inline JS): the checkbox is visually hidden; the label (👁) toggles it;
     masked text is emulated with -webkit-text-security (Chromium/Safari) and
     a dotted fallback font elsewhere. Firefox ignores text-security — users
     there simply see the password; type=text is required for the CSS swap. */
  .pw {
    -webkit-text-security: disc;
    font-family: "Vazirmatn", monospace;
  }
  @supports not (-webkit-text-security: disc) {
    .pw { letter-spacing: 2px; color: transparent; text-shadow: 0 0 0 #4b5563; }
  }
  .pw-toggle { position: absolute; opacity: 0; pointer-events: none; inset-inline-end: 8px; width: 1.4em; height: 1.4em; margin: 0; }
  .pw-toggle:checked ~ .pw { -webkit-text-security: none; letter-spacing: normal; color: var(--ink); text-shadow: none; }
  .eye {
    position: absolute; inset-inline-end: 8px;
    border: 0; background: transparent; cursor: pointer;
    font-size: 1rem; opacity: .55; padding: 4px;
    border-radius: 8px;
    transition: opacity .15s, background .15s;
  }
  .eye:hover { opacity: 1; background: rgba(0,183,189,.12); }

  button[type="submit"] {
    position: relative;
    margin-top: 6px;
    padding: .8rem 1rem;
    border: 0; border-radius: 12px;
    background: linear-gradient(120deg, var(--teal-dark), var(--teal));
    color: #fff;
    font-size: 1rem; font-weight: 700; font-family: inherit;
    cursor: pointer;
    overflow: hidden;
    box-shadow: 0 8px 22px rgba(0,132,138,.32);
    transition: transform .15s, box-shadow .18s, filter .18s;
  }
  button[type="submit"]::after {
    content: "";
    position: absolute; inset: 0;
    background: linear-gradient(100deg, transparent 20%, rgba(255,255,255,.35) 50%, transparent 80%);
    transform: translateX(-130%);
    animation: shimmer 3.2s ease-in-out .8s infinite;
  }
  @keyframes shimmer { 0% { transform: translateX(-130%); } 55%, 100% { transform: translateX(130%); } }
  button[type="submit"]:hover { filter: brightness(1.06); box-shadow: 0 10px 26px rgba(0,132,138,.4); }
  button[type="submit"]:active { transform: translateY(1px) scale(.99); }

  .error {
    color: #b42318; background: #fef3f2; border: 1px solid #fecdca;
    border-inline-start: 4px solid var(--crimson);
    border-radius: 10px; padding: .6rem .9rem; font-size: .86rem;
    animation: shake .4s;
  }
  @keyframes shake {
    0%, 100% { transform: none; }
    25% { transform: translateX(5px); }
    50% { transform: translateX(-5px); }
    75% { transform: translateX(3px); }
  }
  .notice {
    color: #175cd3; background: #eff8ff; border: 1px solid #b2ddff;
    border-radius: 10px; padding: .6rem .9rem; font-size: .86rem;
  }

  .page-foot { margin-top: 4px; font-size: .76rem; color: #9aa4aa; display: flex; align-items: center; gap: 6px; }
  .page-foot .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--teal); box-shadow: 0 0 0 3px rgba(0,183,189,.18); }

  /* responsive: single column on phones, brand panel becomes a slim header */
  @media (max-width: 860px) {
    .shell { grid-template-columns: 1fr; }
    .brand { padding: 26px 28px; gap: 10px; }
    .brand ul { display: none; }
    .brand::before, .brand::after { display: none; }
    .panel { padding: 28px 24px 32px; }
    .logo-line img { width: 140px; }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
    .brand li { opacity: 1; }
  }
</style>
</head>
<body>
  <main class="shell">
    <section class="brand" aria-hidden="true">
      <div class="shield">
        <svg viewBox="0 0 24 24"><path d="M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4Zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-3.11v8.8Z"/></svg>
      </div>
      <h2>آتیه‌سازان امید نسل امروز</h2>
      <p class="brand-tag">ارزیابی ریسک و خسارت بیمه‌ای</p>
      <div class="brand-title-underline"></div>
      <ul>
        <li>
          <svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
          <span>ورود یکپارچه به همه سامانه‌های سازمان (SSO)</span>
        </li>
        <li>
          <svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
          <span>دسترسی امن با احراز هویت متمرکز</span>
        </li>
        <li>
          <svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
          <span>محافظت از داده‌های ارزیابی و خسارت</span>
        </li>
      </ul>
      <p class="foot">سامانه احراز هویت متمرکز سازمان</p>
    </section>

    <section class="panel">
      <div class="logo-line">
        <img src="${brandingUrl('logo')}" alt="آتیه‌سازان امید نسل امروز" width="540" height="175" />
        <span class="sep" aria-hidden="true"></span>
        <span class="org">سامانه ورود یکپارچه<br/>Single Sign-On</span>
      </div>

      <h1>${esc(heading)}</h1>
      <p class="sub">${esc(subheading)}</p>

      ${notice}
      ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}

      <form method="post" action="${esc(action)}">
        ${fields}
        <button type="submit">${esc(submitLabel)}</button>
      </form>

      <p class="page-foot"><span class="dot"></span>امنیت حساب کاربری، مسئولیت ما و شماست.</p>
    </section>
  </main>


</body>
</html>`;
}
