/**
 * Login page v4 — the v3 hybrid with the brand logo INSIDE the animated
 * vault, and the whole shape moved to the right of the page
 * (docs/02 steps 3–5) — آتیه‌سازان امید نسل امروز.
 *
 * Changes from v3 (views/v3/hybrid-page.ts):
 * - the static logo chip leaves the band: the brand logo now lives at the
 *   heart of the animated 3D vault — a light chip inside the pulsing core,
 *   wrapped by the three spinning rings (the logo IS the keyhole now)
 * - the vault becomes the band's brand member: first child of the band's
 *   RTL flow (the exact slot v1's logo chip occupied), so the shape sits
 *   directly beside the login inputs and the composition — vault · «ورود»
 *   · rule · form — centers as one unit. v4.1: the shape no longer pins
 *   to the viewport's right edge, which read as detached from the
 *   centered form ("inputs center, brand at the very end of the right")
 * - a --vs ladder scales the shape (260 → 210 → 170px) as the viewport
 *   narrows so it always fits beside the form; the wide elliptical orbit
 *   rings are gone (they belonged to the floating-in-a-void layout — the
 *   motes keep the ambience alive). On phones (where the scene recedes)
 *   a compact logo chip returns above the stacked form, so the brand
 *   never disappears from the page
 *
 * Everything else inherits from the v3 merge: v1's band layout, oversized
 * light inputs and the circular submit overlapping the inputs' right edge;
 * v2's drifting sky blobs, perspective grid floor, floating motes,
 * staggered field entrances and the liquid shine clipped to the circle.
 *
 * v4.2 animation tempo pass (user feedback):
 * - the vault idles ~2.5× slower (tilt 14→35s, rings 9/13/17→22/32/42s,
 *   core pulse 3.6→9s) — calmer at rest; hovering the vault restores the
 *   original speeds on every layer (see .vault-stage:hover)
 * - the five motes drift ~30% faster, each with its own irrational-looking
 *   duration + staggered negative delay so they never visibly sync
 * - v4.3: the mote field grows to twelve glints (same per-dot rules),
 *   a denser ambient drift behind the band
 *
 * Selected with LOGIN_PAGE_VERSION=v4. On this branch v4 is the default.
 *
 * Contract notes (all versions share these):
 * - POST /interaction/:uid with username/password (and /password for the
 *   must-change-password step) — the e2e suites assert name="password"
 *   and the SSO auto-approve flow relies on this form's presence.
 * - Zero JavaScript: helmet's default CSP blocks inline scripts. The
 *   password visibility toggle is a CSS checkbox pattern; autofocus is the
 *   HTML attribute. Login works with JS fully disabled.
 * - The submit circle overlaps the inputs' physical RIGHT edge (the free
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
export function renderLogoVaultLoginPage(opts: {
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
    --bg-0: #081a20;
    --bg-1: #0e2b34;
    --bg-glow: #1c4f5e;
    --ink-on-light: #26313a;
    --muted: #9cc3cb;
    --muted-2: #8fb4bc;
    --muted-3: #6e929a;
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
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 24px 88px; /* bottom room for the footer note */
    line-height: 1.7;
    overflow-x: hidden;
    position: relative;
    background: var(--bg-0);
  }

  /* ── the v2 scene, behind everything ─────────────────────────── */

  /* layer 1: animated gradient-mesh sky — three drifting teal blobs */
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

  /* faint grid floor — 2D parallax lines sliding toward the horizon.
     right:auto + width in % keep it inside the viewport (position:fixed
     elements ignore ancestor overflow). */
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

  /* layer 2: the 3D gyroscopic vault — three CSS-3D rings around the brand
     logo plate. v4.1: the shape is a BAND MEMBER, not a viewport decoration
     — position: static inside the band's flex flow (the slot v1's logo chip
     occupied), so it renders directly beside the login inputs and moves
     with the composition. --vs is the ring box size; the ladder below
     scales it down as the viewport narrows. perspective needs a
     positioned ancestor — the .vault-stage wrapper provides it. */
  :root { --vs: 260px; }
  .vault-stage {
    position: relative; z-index: 0;
    flex: none;
    width: var(--vs); height: var(--vs);
    perspective: 900px;
    /* hoverable on purpose: hovering the vault restores its original
       (faster) idle speeds — see the .vault-stage:hover rules below.
       pointer-events must stay on for :hover to ever fire. */
  }
  .vault {
    position: absolute; left: 0; top: 0;
    width: var(--vs); height: var(--vs);
    transform-style: preserve-3d;
    /* v4.2: the vault idles ~2.5× slower (calmer, less busy on screen);
       hovering snaps every layer back to its original speed. */
    animation: vaultTilt 35s ease-in-out infinite alternate;
  }
  /* hover = the vault's original, livelier tempo. Changing
     animation-duration mid-flight makes the current progress jump
     slightly (progress = elapsed / duration) — accepted here: the
     vault is decorative, and the jump reads as the shape "waking up". */
  .vault-stage:hover .vault { animation-duration: 14s; }
  @keyframes vaultTilt {
    from { transform: rotateX(18deg) rotateY(-12deg); }
    to   { transform: rotateX(26deg) rotateY(14deg); }
  }
  .ring {
    position: absolute; inset: 0;
    border: 2px solid rgba(0, 183, 189, .5);
    border-radius: 18px;
    box-shadow: 0 0 24px rgba(0, 183, 189, .25), inset 0 0 24px rgba(0, 183, 189, .12);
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
  .vault-stage:hover .ring.r1 { animation-duration: 9s; }
  .vault-stage:hover .ring.r2 { animation-duration: 13s; }
  .vault-stage:hover .ring.r3 { animation-duration: 17s; }
  @keyframes spinX { from { transform: rotateX(0deg); } to { transform: rotateX(360deg); } }
  @keyframes spinY { from { transform: rotateY(0deg); } to { transform: rotateY(360deg); } }
  @keyframes spinZ { from { transform: rotateZ(0deg) scale3d(.72,.72,.72); } to { transform: rotateZ(360deg) scale3d(.72,.72,.72); } }

  /* the core — a pulsing plate holding the brand logo. The logo is the
     keyhole now: a light chip (the paper bg makes the dark logo readable)
     softly breathing inside the spinning rings. Sized from the --vs ladder
     so the plate keeps its proportion as the shape scales down. */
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
  .vault-stage:hover .core { animation-duration: 3.6s; }
  @keyframes corePulse {
    0%, 100% { box-shadow: 0 0 36px rgba(0,183,189,.34), inset 0 0 16px rgba(0,183,189,.22); transform: translate(-50%,-50%) scale(1); }
    50%      { box-shadow: 0 0 64px rgba(0,183,189,.55), inset 0 0 22px rgba(0,183,189,.34); transform: translate(-50%,-50%) scale(1.06); }
  }
  .core-plate {
    background: #f4f8f9;
    border-radius: 18px;
    padding: 12px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, .45);
  }
  .core-plate img { display: block; width: calc(var(--vs) * .38); height: auto; }

  /* floating motes — 2D glints for depth. v4.1 drops the wide elliptical
     orbit rings: they were sized for the floating-in-a-void layout and
     would spill over the form when the vault sits in the band. The motes
     keep the ambience alive. */
  .motes span {
    position: fixed; z-index: -1; border-radius: 50%;
    background: rgba(156, 240, 244, .75);
    box-shadow: 0 0 8px 1px rgba(0,227,232,.5);
    animation: moteFloat ease-in-out infinite alternate;
    pointer-events: none;
  }
  /* v4.3: the mote field grows 5 → 12 glints. Same rules as v4.2, kept
     for every new dot: its own position on the page, its own size, its
     own irrational-looking duration in the 4.4–8.2s band, and a
     staggered negative delay — twelve phases that never line up, so the
     field reads as random ambient drift, not a looping pattern. */
  .motes span:nth-child(1) { left: 12%; top: 22%; width: 4px; height: 4px; animation-duration: 4.8s; animation-delay: -1.9s; }
  .motes span:nth-child(2) { left: 84%; top: 30%; width: 3px; height: 3px; animation-duration: 6.3s; animation-delay: -3.7s; }
  .motes span:nth-child(3) { left: 22%; top: 74%; width: 5px; height: 5px; animation-duration: 7.9s; animation-delay: -2.3s; }
  .motes span:nth-child(4) { left: 70%; top: 82%; width: 3px; height: 3px; animation-duration: 5.5s; animation-delay: -4.1s; }
  .motes span:nth-child(5) { left: 46%; top: 12%; width: 4px; height: 4px; animation-duration: 7.1s; animation-delay: -0.6s; }
  .motes span:nth-child(6) { left: 33%; top: 46%; width: 3px; height: 3px; animation-duration: 4.4s; animation-delay: -2.8s; }
  .motes span:nth-child(7) { left: 91%; top: 63%; width: 4px; height: 4px; animation-duration: 6.9s; animation-delay: -5.2s; }
  .motes span:nth-child(8) { left: 8%; top: 88%; width: 3px; height: 3px; animation-duration: 8.2s; animation-delay: -1.4s; }
  .motes span:nth-child(9) { left: 58%; top: 36%; width: 5px; height: 5px; animation-duration: 5.2s; animation-delay: -6.3s; }
  .motes span:nth-child(10) { left: 39%; top: 68%; width: 3px; height: 3px; animation-duration: 7.4s; animation-delay: -3.1s; }
  .motes span:nth-child(11) { left: 78%; top: 8%; width: 4px; height: 4px; animation-duration: 6.1s; animation-delay: -4.7s; }
  .motes span:nth-child(12) { left: 5%; top: 52%; width: 3px; height: 3px; animation-duration: 5.8s; animation-delay: -0.9s; }
  @keyframes moteFloat {
    from { transform: translate3d(0, 0, 0); opacity: .35; }
    to   { transform: translate3d(0, -26px, 0); opacity: 1; }
  }

  /* ── the band: vault · label · divider · form ────────────────────
     v1's structure, with the vault shape as the band's first (brand)
     member — the logo lives inside the animated shape instead of a
     static chip. Entrance is a staged rise (band first, then its fields
     cascade in like v2). */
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

  /* compact logo chip — ONLY shown on phones, where the scene recedes and
     the vault (with the logo inside it) is display:none. On desktop the
     brand lives in the animated vault instead. */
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

  /* the form column (leftmost zone in RTL) */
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
  form > * { animation: fieldIn .55s cubic-bezier(.2,.7,.2,1) both; }
  form > *:nth-child(1) { animation-delay: .30s; }
  form > *:nth-child(2) { animation-delay: .40s; }
  form > *:nth-child(3) { animation-delay: .50s; }
  @keyframes fieldIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }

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
    transform: translateY(-2px); /* the v2 focus-lift, kept subtle for the flat fields */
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

  /* the circular submit — the v1 signature: overlaps the right (outer) edge
     of the LAST row, the password field. Gains the v2 liquid shine pass. */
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
    overflow: hidden;
    transition: transform .15s, filter .18s, box-shadow .18s;
  }
  .go svg { width: 38px; height: 38px; fill: #fff; }
  .go .btn-text { display: none; }
  /* the v2 sliding shine, clipped to the circle */
  .go::after {
    content: "";
    position: absolute; top: 0; bottom: 0;
    width: 44%;
    right: -60%;
    background: linear-gradient(105deg, transparent 20%, rgba(255,255,255,.38) 50%, transparent 80%);
    transform: skewX(-18deg);
    animation: shinePass 3.4s 1.2s ease-in-out infinite;
  }
  @keyframes shinePass {
    0% { right: -60%; }
    55%, 100% { right: 130%; }
  }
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

  /* --vs ladder: the vault shrinks as the viewport narrows so the band's
     composition — vault · label · rule · form — always fits and stays
     centered as one unit. (Below 760px the scene recedes entirely and the
     compact logo chip returns — media query below.) */
  @media (max-width: 1240px) { :root { --vs: 210px; } }
  @media (max-width: 1000px) { :root { --vs: 170px; } }

  /* responsive: the band stacks exactly like v1; the scene recedes (vault and
     orbits hide — the phone viewport has no room for them), so the compact
     logo chip returns to keep the brand on the page, and the circle becomes
     a wide labeled button. */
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
    .go:active { bottom: 0; }
    /* no room for the shape beside a stacked band */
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

  <div class="motes" aria-hidden="true">
    <span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span>
  </div>

  <main class="band">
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
