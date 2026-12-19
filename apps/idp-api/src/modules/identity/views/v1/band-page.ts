/**
 * Login page v1 — the original "Ricochet-style" band layout (docs/02 steps
 * 3–5) — آتیه‌سازان امید نسل امروز.
 *
 * Design: (user-requested reference) adapted to the Persian RTL brand —
 * dark teal-navy full-viewport background with a soft radial glow, a single
 * horizontally-centered band (logo chip · hairline divider · big muted «ورود»
 * label · form column), oversized light inputs, and a large circular submit
 * button overlapping the inputs' outer edge. No card, no split panels —
 * generous negative space is the design.
 *
 * Selected with LOGIN_PAGE_VERSION=v1 (the default — the base design).
 *
 * Contract notes (all versions share these):
 * - POST /interaction/:uid with username/password (and /password for the
 *   must-change-password step) — the e2e suites assert name="password"
 *   and the SSO auto-approve flow relies on this form's presence.
 * - Zero JavaScript: helmet's default CSP blocks inline scripts. The
 *   password visibility toggle is a CSS checkbox pattern; autofocus is the
 *   HTML attribute. Login works with JS fully disabled.
 * - The band is mirrored for RTL: logo sits right, the form column left.
 *   The submit circle overlaps the inputs' physical RIGHT edge (the free
 *   end — credentials are latin, so typed text starts from the physical
 *   left), so inputs carry extra right padding to stay readable under it.
 */

import { brandingUrl } from '../../branding-assets.js';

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

  // Inputs are plain (no icons) like the reference; the password toggle eye
  // sits at the text-start edge, the submit circle at the other edge.
  const fields = step
    ? `
        <input type="hidden" name="userId" value="${esc(step.userId)}" />
        <input id="password" type="text" name="password" class="pw" autocomplete="new-password"
               required minlength="10" placeholder="رمز عبور جدید — حداقل ۱۰ کاراکتر" dir="ltr"
               aria-label="رمز عبور جدید" autofocus />
        <input id="confirm" type="text" name="confirm" class="pw" autocomplete="new-password"
               required minlength="10" placeholder="تکرار رمز عبور جدید" dir="ltr"
               aria-label="تکرار رمز عبور جدید" />`
    : `
        <input id="username" type="text" name="username" autocomplete="username"
               required placeholder="نام کاربری" dir="ltr" aria-label="نام کاربری" autofocus />
        <div class="pw-slot">
          <input type="checkbox" id="show-pw" class="pw-toggle" aria-label="نمایش رمز" tabindex="-1" />
          <input id="password" type="text" name="password" class="pw" autocomplete="current-password"
                 required placeholder="••••••••" dir="ltr" aria-label="رمز عبور" />
          <label for="show-pw" class="eye" title="نمایش / پنهان‌سازی رمز">👁</label>
        </div>`;

  const label = step ? 'رمز جدید' : 'ورود';
  const heading = step ? 'تعیین رمز عبور جدید' : 'ورود به سامانه‌های سازمان';
  const submitLabel = step ? 'ثبت و ادامه' : 'ورود';
  // The reference page's playful one-liner, Persianized.
  const aside = step
    ? 'ورود نخست با رمز موقت — برای ادامه، یک رمز عبور اختصاصی برای حساب خود تعیین کنید.'
    : 'رمزتان را فراموش کرده‌اید؟ اتفاقاً برای همه پیش می‌آید — با پشتیبانی فناوری اطلاعات تماس بگیرید تا بازیابی‌اش کنیم.';

  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="dark" />
<title>ورود — آتیه‌سازان امید نسل امروز</title>
<link rel="icon" type="image/png" href="${brandingUrl('logo')}" />
<style>
  :root {
    --teal: ${BRAND.teal};
    --teal-dark: ${BRAND.tealDark};
    --teal-deep: ${BRAND.tealDeep};
    --crimson: ${BRAND.crimson};
    --bg-0: #0f2830;
    --bg-1: #173b46;
    --bg-glow: #1f5262;
    --ink-on-light: #26313a;
    --muted: #9cc3cb;
    --muted-2: #8fb4bc;
    --muted-3: #73989f;
    --line: #45656f;
    --field: #eef2f3;
    --coral: #ff8f8c;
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
    color: #f2f7f8;
    background:
      radial-gradient(1100px 560px at 50% 42%, var(--bg-glow) 0%, var(--bg-1) 48%, var(--bg-0) 100%);
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 24px 88px; /* bottom room for the footer note */
    line-height: 1.7;
  }

  /* ── the centered band: logo · divider · label · form ── */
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

  /* logo chip: the brand logo is dark-on-transparent, unreadable on the
     dark background — mount it on a light rounded chip. */
  .logo-chip {
    flex: none;
    background: #f4f8f9;
    border-radius: 14px;
    padding: 16px 22px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, .35);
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
  }
  .big-label .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  /* ── form column (leftmost zone in RTL) ── */
  .form-col {
    flex: 1 1 auto;
    min-width: 0;
    max-width: 560px;
    /* the submit circle protrudes toward the label over the inputs' right
       edge — reserve room for it on the band-facing side (physical right) */
    padding-right: 52px;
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

  .error {
    margin: 0;
    color: var(--coral);
    font-size: 1.02rem;
    font-weight: 700;
    animation: shake .4s;
  }
  @keyframes shake {
    0%, 100% { transform: none; }
    25% { transform: translateX(5px); }
    50% { transform: translateX(-5px); }
    75% { transform: translateX(3px); }
  }
  .notice { margin: 0; color: #b8e0e3; font-size: .92rem; }

  form {
    position: relative; /* anchor for the circle button */
    display: flex;
    flex-direction: column;
    gap: 22px;
  }

  input[type="text"], input[type="password"] {
    width: 100%;
    height: 62px;
    padding: 0 64px 0 20px; /* right padding: typed text must not slide under the circle */
    border: 0;
    border-radius: 10px;
    background: var(--field);
    color: var(--ink-on-light);
    font-family: inherit;
    font-size: 1.05rem;
    box-shadow: 0 3px 10px rgba(0, 0, 0, .35), inset 0 0 0 1px rgba(255, 255, 255, .35);
    transition: box-shadow .18s, transform .18s;
  }
  input[type="text"]::placeholder, input[type="password"]::placeholder { color: #6d7c84; }
  input[type="text"]:focus, input[type="password"]:focus {
    outline: none;
    box-shadow: 0 3px 10px rgba(0, 0, 0, .35), 0 0 0 4px rgba(0, 183, 189, .35);
  }

  /* CSP-safe password visibility (helmet's default script-src 'self' blocks
     inline JS): the checkbox is visually hidden; the label (👁) toggles it;
     masked text is emulated with -webkit-text-security (Chromium/Safari) and
     a dotted fallback font elsewhere. Firefox ignores text-security — users
     there simply see the password; type=text is required for the CSS swap. */
  .pw-slot { position: relative; }
  .pw-slot .pw { padding-right: 64px; }
  .pw {
    -webkit-text-security: disc;
    font-family: "Vazirmatn", monospace;
  }
  @supports not (-webkit-text-security: disc) {
    .pw { letter-spacing: 2px; color: transparent; text-shadow: 0 0 0 #4b5563; }
  }
  .pw-toggle { position: absolute; opacity: 0; pointer-events: none; left: 8px; top: 50%; transform: translateY(-50%); width: 1.4em; height: 1.4em; margin: 0; }
  .pw-toggle:checked ~ .pw { -webkit-text-security: none; letter-spacing: normal; color: var(--ink-on-light); text-shadow: none; }
  .eye {
    position: absolute; left: 8px; top: 50%; transform: translateY(-50%);
    border: 0; background: transparent; cursor: pointer;
    font-size: 1rem; opacity: .55; padding: 4px;
    border-radius: 8px;
    transition: opacity .15s, background .15s;
  }
  .eye:hover { opacity: 1; background: rgba(38, 49, 58, .12); }

  /* the circular submit — overlaps the right (outer) edge of the LAST row,
     the password field: like the reference it rides the inputs' end, but
     anchored to the final row so it can never cover a typed password in
     the row above. Desktop: icon-only (the accessible name carries the
     label). The mobile media query below swaps it to a wide labeled
     button and re-shows the text. */
  .go {
    position: absolute;
    left: 100%;
    bottom: -17px; /* circle center on the last input's vertical middle */
    width: 96px;
    height: 96px;
    margin-left: -48px; /* half over the inputs, half beyond */
    border: 0;
    border-radius: 50%;
    background: linear-gradient(145deg, var(--teal) 0%, var(--teal-dark) 70%);
    box-shadow: 0 12px 30px rgba(0, 132, 138, .45), 0 3px 8px rgba(0, 0, 0, .4);
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: transform .15s, filter .18s, box-shadow .18s;
  }
  .go svg { width: 38px; height: 38px; fill: #fff; }
  .go .btn-text { display: none; }
  .go:hover { filter: brightness(1.08); box-shadow: 0 14px 34px rgba(0, 132, 138, .55), 0 3px 8px rgba(0, 0, 0, .4); }
  .go:active { bottom: -20px; }
  .go:focus-visible { outline: 3px solid rgba(0, 183, 189, .6); outline-offset: 3px; }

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

  /* responsive: the band stacks; the circle becomes a wide button (its
     protrusion needs horizontal room a phone viewport doesn't have) */
  @media (max-width: 760px) {
    body { padding: 28px 20px 72px; align-items: flex-start; }
    .band { flex-direction: column; align-items: stretch; gap: 22px; width: min(480px, 100%); margin: auto 0; }
    .logo-chip { align-self: center; padding: 10px 14px; }
    .logo-chip img { width: 138px; }
    .rule { display: none; }
    .big-label { display: none; }
    .headline { display: none; }
    .form-col { padding-right: 0; max-width: none; }
    input[type="text"], input[type="password"] { padding: 0 18px 0 18px; height: 58px; }
    .pw-slot .pw { padding-right: 18px; padding-left: 44px; }
    .pw-toggle, .eye { left: 8px; }
    .go {
      position: static;
      transform: none;
      width: 100%;
      height: 58px;
      margin: 2px 0 0;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      font-family: inherit;
      font-size: 1.05rem;
      font-weight: 700;
      color: #fff;
    }
    .go .btn-text { display: inline; }
    .go svg { margin: 0; width: 22px; height: 22px; }
    .go:hover { transform: none; }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
  }
</style>
</head>
<body>
  <main class="band">
    <div class="logo-chip">
      <img src="${brandingUrl('logo')}" alt="آتیه‌سازان امید نسل امروز" width="540" height="175" />
    </div>
    <span class="rule" aria-hidden="true"></span>
    <h1 class="big-label">${esc(label)}<span class="visually-hidden"> — ${esc(heading)}</span></h1>

    <section class="form-col">
      ${step ? '' : `<h2 class="headline">${esc(heading)}</h2>`}
      ${step ? `<p class="notice">${esc(heading)}</p>` : ''}
      ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}

      <form method="post" action="${esc(action)}">
        ${fields}
        <button class="go" type="submit" aria-label="${esc(submitLabel)}" title="${esc(submitLabel)}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4.5 7 12l7.5 7.5 1.8-1.8L10.6 12l5.7-5.7z"/></svg>
          <span class="btn-text">${esc(submitLabel)}</span>
        </button>
      </form>

      <p class="aside">${esc(aside)}</p>
    </section>
  </main>

  <p class="foot">سامانه احراز هویت متمرکز سازمان — آتیه‌سازان امید نسل امروز</p>
</body>
</html>`;
}
