/**
 * Login page v2 — the modern animated redesign (docs/02 steps 3–5).
 *
 * Selected with LOGIN_PAGE_VERSION=v2.
 *
 * Design: "modern 3D" — a pure-CSS isometric scene behind a glassmorphism
 * auth card. The visual story: this is the CENTRAL identity vault that every
 * org system unlocks with one login, so the background is a slowly rotating
 * 3D "vault cube" with orbiting key rings and drifting glow orbs (CSS
 * keyframes + perspective/transform-3d — NO JavaScript: helmet's default CSP
 * blocks inline scripts, and login must work with JS fully disabled).
 *
 * Layers (back → front):
 *   1. animated gradient-mesh sky + faint grid floor (2D parallax drift)
 *   2. the 3D vault: 3 stacked cube rings rotating on independent CSS 3D
 *      axes, a floating keyhole chip in the middle, glow pulse
 *   3. orbiting satellite dots on elliptical rings (2D)
 *   4. the glass card: backdrop-blur, staggered field entrances, animated
 *      gradient border sheen, focus-lift inputs, submit with liquid shine
 *
 * Contract notes (unchanged — the e2e suites assert these):
 * - POST /interaction/:uid with username/password (and /password for the
 *   must-change-password step) with name="password"/name="username".
 * - Zero JavaScript: password visibility stays the CSS checkbox pattern,
 *   autofocus is the HTML attribute, @keyframes carry every animation.
 * - dir="rtl" Persian; the brand name and /branding/logo.png appear on
 *   the same render (sso-session.e2e-spec).
 * - prefers-reduced-motion: every animation collapses to a static frame.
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
export function renderVaultLoginPage(opts: {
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

  const heading = step ? 'تعیین رمز عبور جدید' : 'ورود به سامانه‌های سازمان';
  const submitLabel = step ? 'ثبت و ادامه' : 'ورود';
  const aside = step
    ? 'ورود نخست با رمز موقت — برای ادامه، یک رمز عبور اختصاصی برای حساب خود تعیین کنید.'
    : 'یک بار وارد شوید، به همه سامانه‌های سازمان دسترسی دارید — حساب و رمز شما نزد تیم فناوری اطلاعات امن است.';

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
    --line: #3d626c;
    --field: rgba(238, 242, 243, .96);
    --coral: #ff8f8c;
    --card: rgba(14, 38, 47, .62);
    --sheen: conic-gradient(from 220deg, transparent 0 24%, rgba(0,183,189,.55) 32%, rgba(160,255,250,.8) 38%, rgba(0,183,189,.55) 44%, transparent 52% 100%);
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

  /* ── layer 1: animated gradient-mesh sky ───────────────────────
     Three oversized radial blobs, hue-shifted teal→cyan→deep, drifting on
     slow independent loops — a "liquid glass" sky that never repeats its
     composite frame within a viewer's attention span. */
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

  /* faint grid floor — 2D parallax: perspective-tilled lines sliding toward
     the horizon, the classic "tech vault" ground plane. right:auto + inset
     from left keep it inside the viewport (position:fixed elements ignore
     ancestor overflow, so a -50% right offset would widen the scroll area). */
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

  /* ── layer 2: the 3D vault ─────────────────────────────────────
     Three square rings built from border strips, each rotated in 3D and
     spinning on its own axis/speed — together they read as a gyroscopic
     cube cage around a glowing keyhole core. transform-style: preserve-3d
     on the stage makes the rotations composite in real 3D. */
  .vault-stage {
    position: fixed; z-index: -1;
    left: 50%; top: 46%;
    width: 0; height: 0;
    perspective: 900px;
    pointer-events: none;
    overflow: visible;
  }
  /* overflow:hidden here would flatten the rings' 3D escape (clipping the
     preserve-3d children mid-rotation) — instead the .vault box itself stays
     viewport-centered and modest (280px), so its rings never add scroll
     width; the tilt animates within that box. */
  .vault {
    position: absolute; left: -140px; top: -140px;
    width: 280px; height: 280px;
    transform-style: preserve-3d;
    animation: vaultTilt 14s ease-in-out infinite alternate;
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
  }
  .ring.r1 { animation: spinX 9s linear infinite; }
  .ring.r2 {
    border-color: rgba(156, 240, 244, .42);
    animation: spinY 13s linear infinite;
  }
  .ring.r3 {
    border-color: rgba(0, 148, 155, .55);
    animation: spinZ 17s linear infinite;
  }
  @keyframes spinX { from { transform: rotateX(0deg); } to { transform: rotateX(360deg); } }
  @keyframes spinY { from { transform: rotateY(0deg); } to { transform: rotateY(360deg); } }
  @keyframes spinZ { from { transform: rotateZ(0deg) scale3d(.72,.72,.72); } to { transform: rotateZ(360deg) scale3d(.72,.72,.72); } }

  /* the keyhole core — a softly pulsing chip with the brand logo mark */
  .core {
    position: absolute; left: 50%; top: 50%;
    width: 96px; height: 96px;
    transform: translate(-50%, -50%);
    border-radius: 26px;
    background: radial-gradient(circle at 32% 28%, #10444c, #062229 78%);
    box-shadow: 0 0 44px rgba(0, 183, 189, .4), inset 0 0 18px rgba(0, 183, 189, .25);
    display: grid; place-items: center;
    animation: corePulse 3.6s ease-in-out infinite;
  }
  @keyframes corePulse {
    0%, 100% { box-shadow: 0 0 36px rgba(0,183,189,.34), inset 0 0 16px rgba(0,183,189,.22); transform: translate(-50%,-50%) scale(1); }
    50%      { box-shadow: 0 0 64px rgba(0,183,189,.55), inset 0 0 22px rgba(0,183,189,.34); transform: translate(-50%,-50%) scale(1.06); }
  }
  .core::after { /* keyhole glyph */
    content: "";
    width: 30px; height: 30px;
    border-radius: 50%;
    border: 5px solid rgba(0, 227, 232, .9);
    box-shadow: 0 14px 0 -2px rgba(0, 227, 232, .9);
    filter: drop-shadow(0 0 6px rgba(0,227,232,.8));
  }

  /* orbiting satellite dots — 2D elliptical rings behind the card */
  .orbits { position: fixed; inset: 0; z-index: -1; overflow: hidden; pointer-events: none; }
  .orbit {
    position: absolute; left: 50%; top: 46%;
    width: 420px; height: 420px;
    margin: -210px 0 0 -210px;
    border: 1px dashed rgba(0, 183, 189, .22);
    border-radius: 50%;
    animation: orbitSpin 30s linear infinite;
  }
  .orbit::before {
    content: "";
    position: absolute; top: -5px; left: 50%;
    width: 10px; height: 10px; margin-left: -5px;
    border-radius: 50%;
    background: var(--teal);
    box-shadow: 0 0 14px 2px rgba(0, 227, 232, .75);
  }
  .orbit.o2 {
    width: 560px; height: 300px; margin: -150px 0 0 -280px;
    border-color: rgba(156, 240, 244, .14);
    animation: orbitSpin 44s linear infinite reverse;
  }
  .orbit.o2::before { background: #9cf0f4; box-shadow: 0 0 12px 2px rgba(156,240,244,.7); }
  @keyframes orbitSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

  /* floating dust motes — a handful of tiny 2D glints for depth */
  .motes span {
    position: fixed; z-index: -1; border-radius: 50%;
    background: rgba(156, 240, 244, .75);
    box-shadow: 0 0 8px 1px rgba(0,227,232,.5);
    animation: moteFloat ease-in-out infinite alternate;
    pointer-events: none;
  }
  .motes span:nth-child(1) { left: 12%; top: 22%; width: 4px; height: 4px; animation-duration: 7s; }
  .motes span:nth-child(2) { left: 84%; top: 30%; width: 3px; height: 3px; animation-duration: 9s; animation-delay: -3s; }
  .motes span:nth-child(3) { left: 22%; top: 74%; width: 5px; height: 5px; animation-duration: 11s; animation-delay: -6s; }
  .motes span:nth-child(4) { left: 70%; top: 82%; width: 3px; height: 3px; animation-duration: 8s; animation-delay: -2s; }
  .motes span:nth-child(5) { left: 46%; top: 12%; width: 4px; height: 4px; animation-duration: 10s; animation-delay: -5s; }
  @keyframes moteFloat {
    from { transform: translate3d(0, 0, 0); opacity: .35; }
    to   { transform: translate3d(0, -26px, 0); opacity: 1; }
  }

  /* ── the glass auth card ─────────────────────────────────────── */
  .card {
    position: relative;
    width: min(460px, 100%);
    padding: clamp(26px, 4vw, 40px) clamp(22px, 4vw, 36px) clamp(24px, 3vw, 34px);
    border-radius: 24px;
    background: var(--card);
    -webkit-backdrop-filter: blur(18px);
    backdrop-filter: blur(18px);
    box-shadow: 0 24px 70px rgba(0, 0, 0, .5), inset 0 1px 0 rgba(255, 255, 255, .08);
    animation: cardIn .7s cubic-bezier(.18, .8, .26, 1) both;
  }
  @keyframes cardIn {
    from { opacity: 0; transform: translateY(26px) scale(.97); }
    to   { opacity: 1; transform: none; }
  }
  /* animated sheen border: a conic gradient rotating behind the card edge —
     the "live" glow that traces the glass. */
  .card::before {
    content: "";
    position: absolute; inset: -2px;
    border-radius: 26px;
    padding: 2px;
    background: var(--sheen);
    -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    -webkit-mask-composite: xor;
    mask-composite: exclude;
    animation: sheenSpin 7s linear infinite;
    pointer-events: none;
  }
  @keyframes sheenSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

  .card-head { display: flex; align-items: center; gap: 14px; margin-bottom: 6px; }
  .logo-chip {
    flex: none;
    background: #f4f8f9;
    border-radius: 14px;
    padding: 8px 12px;
    box-shadow: 0 8px 22px rgba(0, 0, 0, .4);
    animation: chipIn .6s .1s cubic-bezier(.2,.7,.2,1) both;
  }
  @keyframes chipIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
  .logo-chip img { display: block; width: 132px; height: auto; }

  .card h1 {
    margin: 14px 0 2px;
    font-size: clamp(1.25rem, 3vw, 1.55rem);
    font-weight: 800;
    background: linear-gradient(92deg, #eafcff 30%, var(--teal) 75%);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    animation: fadeUp .55s .18s ease-out both;
  }
  .tagline {
    margin: 0 0 22px;
    font-size: .9rem;
    color: var(--muted);
    animation: fadeUp .55s .26s ease-out both;
  }
  @keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }

  .error {
    margin: 0 0 14px;
    color: var(--coral);
    font-size: 1rem;
    font-weight: 700;
    animation: shake .4s, fadeUp .3s ease-out;
  }
  @keyframes shake {
    0%, 100% { transform: none; }
    25% { transform: translateX(5px); }
    50% { transform: translateX(-5px); }
    75% { transform: translateX(3px); }
  }
  .notice { margin: 0 0 14px; color: #b8e0e3; font-size: .92rem; animation: fadeUp .45s .2s ease-out both; }

  form { display: flex; flex-direction: column; gap: 16px; }

  .field {
    position: relative;
    animation: fieldIn .55s cubic-bezier(.2,.7,.2,1) both;
  }
  .field:nth-of-type(1) { animation-delay: .32s; }
  .field:nth-of-type(2) { animation-delay: .42s; }
  .field:nth-of-type(3) { animation-delay: .52s; }
  @keyframes fieldIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }

  input[type="text"], input[type="password"] {
    width: 100%;
    height: 58px;
    padding: 0 18px;
    border: 1px solid rgba(255, 255, 255, .14);
    border-radius: 14px;
    background: rgba(255, 255, 255, .07);
    color: #eef6f7;
    font-family: inherit;
    font-size: 1.02rem;
    caret-color: var(--teal);
    box-shadow: inset 0 1px 2px rgba(0, 0, 0, .25);
    transition: border-color .2s, box-shadow .2s, background .2s, transform .2s;
  }
  input[type="text"]::placeholder, input[type="password"]::placeholder { color: #7fa2ab; }
  input[type="text"]:focus, input[type="password"]:focus {
    outline: none;
    background: rgba(255, 255, 255, .1);
    border-color: var(--teal);
    box-shadow: 0 0 0 4px rgba(0, 183, 189, .22), inset 0 1px 2px rgba(0, 0, 0, .25);
    transform: translateY(-2px);
  }

  /* CSP-safe password visibility (helmet's default script-src 'self' blocks
     inline JS): the checkbox is visually hidden; the label (👁) toggles it;
     masked text is emulated with -webkit-text-security (Chromium/Safari) and
     a dotted fallback font elsewhere. Firefox ignores text-security — users
     there simply see the password; type=text is required for the CSS swap. */
  .pw-slot { position: relative; }
  .pw-slot .pw { padding-left: 46px; }
  .pw {
    -webkit-text-security: disc;
    font-family: "Vazirmatn", monospace;
  }
  @supports not (-webkit-text-security: disc) {
    .pw { letter-spacing: 2px; color: transparent; text-shadow: 0 0 0 #cfe6ea; }
  }
  .pw-toggle { position: absolute; opacity: 0; pointer-events: none; right: 8px; top: 50%; transform: translateY(-50%); width: 1.4em; height: 1.4em; margin: 0; }
  .pw-toggle:checked ~ .pw { -webkit-text-security: none; letter-spacing: normal; color: #eef6f7; text-shadow: none; }
  .eye {
    position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
    border: 0; background: transparent; cursor: pointer;
    font-size: 1rem; opacity: .6; padding: 4px;
    border-radius: 8px;
    transition: opacity .15s, background .15s;
  }
  .eye:hover { opacity: 1; background: rgba(255, 255, 255, .12); }

  /* liquid-shine submit: gradient that slides across on hover, ripple-scale
     press, arrow that nudges toward the label. */
  .go {
    position: relative;
    height: 58px;
    border: 0;
    border-radius: 14px;
    background: linear-gradient(140deg, var(--teal) 0%, var(--teal-dark) 62%, var(--teal-deep) 100%);
    color: #fff;
    font-family: inherit;
    font-size: 1.08rem;
    font-weight: 800;
    letter-spacing: .02em;
    cursor: pointer;
    overflow: hidden;
    box-shadow: 0 10px 26px rgba(0, 132, 138, .45), inset 0 1px 0 rgba(255, 255, 255, .25);
    transition: transform .18s, box-shadow .2s, filter .2s;
    animation: fieldIn .55s .58s cubic-bezier(.2,.7,.2,1) both;
  }
  .go::after { /* the sliding shine */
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
  .go .arrow {
    display: inline-block;
    margin-right: 8px;
    vertical-align: -3px;
    transition: transform .2s;
  }
  .go:hover { transform: translateY(-2px); filter: brightness(1.08); box-shadow: 0 14px 32px rgba(0,132,138,.55), inset 0 1px 0 rgba(255,255,255,.25); }
  .go:hover .arrow { transform: translateX(-4px); }
  .go:active { transform: translateY(0) scale(.985); }
  .go:focus-visible { outline: 3px solid rgba(0, 183, 189, .6); outline-offset: 3px; }

  .aside {
    margin: 18px 0 0;
    color: #cfe4e7;
    font-size: .88rem;
    line-height: 1.9;
    animation: fadeUp .55s .66s ease-out both;
  }

  .foot {
    position: absolute;
    bottom: 26px;
    right: 0;
    left: 0;
    text-align: center;
    font-size: .8rem;
    color: var(--muted-3);
    animation: fadeUp .6s .8s ease-out both;
  }

  /* responsive: the scene scales back (vault hides under the card on the
     narrowest phones), the card keeps the full width. */
  @media (max-width: 760px) {
    body { padding: 26px 18px 72px; align-items: flex-start; }
    .vault { left: -96px; top: -96px; width: 192px; height: 192px; }
    .core { width: 66px; height: 66px; }
    .orbit { width: 300px; height: 300px; margin: -150px 0 0 -150px; }
    .orbit.o2 { width: 380px; height: 220px; margin: -110px 0 0 -190px; }
    .card { border-radius: 20px; }
    input[type="text"], input[type="password"] { height: 54px; }
    .go { height: 54px; }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
    /* keep the static composition visible: entrances freeze at their end
       state via animation:none + the both-fill already applied; the moving
       layers simply rest at their from-frames, which are valid compositions. */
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

  <div class="vault-stage" aria-hidden="true">
    <div class="vault">
      <div class="ring r1"></div>
      <div class="ring r2"></div>
      <div class="ring r3"></div>
      <div class="core"></div>
    </div>
  </div>

  <div class="orbits" aria-hidden="true">
    <div class="orbit o1"></div>
    <div class="orbit o2"></div>
  </div>

  <div class="motes" aria-hidden="true">
    <span></span><span></span><span></span><span></span><span></span>
  </div>

  <main class="card">
    <div class="card-head">
      <div class="logo-chip">
        <img src="${brandingUrl('logo')}" alt="آتیه‌سازان امید نسل امروز" width="540" height="175" />
      </div>
    </div>

    <h1>${esc(heading)}</h1>
    <p class="tagline">ورود یکپارچه — یک حساب، همه سامانه‌ها</p>

    ${step ? `<p class="notice">${esc(heading)}</p>` : ''}
    ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}

    <form method="post" action="${esc(action)}">
      ${fields}
      <button class="go" type="submit">
        <span class="arrow">←</span>${esc(submitLabel)}
      </button>
    </form>

    <p class="aside">${esc(aside)}</p>
  </main>

  <p class="foot">سامانه احراز هویت متمرکز سازمان — آتیه‌سازان امید نسل امروز</p>
</body>
</html>`;
}
