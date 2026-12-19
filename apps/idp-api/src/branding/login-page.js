/* Login-page progressive enhancements — loaded by login-page.ts as a
   same-origin script (helmet's default `script-src 'self'` allows it). The
   login form and the vault's CSS animations work with JS fully disabled;
   this file only adds motion polish.

   1. Vault hover speed-up — changing `animation-duration` on :hover makes
      CSS compute a new phase (progress = elapsed / duration), snapping the
      running animation back. The Web Animations API's playbackRate changes
      speed in place while `currentTime` keeps advancing, so the vault
      accelerates smoothly from its current state and decelerates on leave.

   2. Ambient motes — the count, speed band, size range and spread live in
      MOTE_CONFIG below instead of 12 hand-written CSS nth-child rules, so
      the field can be tuned in one place. Each dot gets its own random
      position, size, duration and negative delay, so they never visibly
      sync. */
(() => {
  const MOTE_CONFIG = {
    count: 35, // number of dots
    duration: [4.0, 12.2], // seconds — faster is livelier
    size: [1, 7], // px range
    // safe area as percentages of the viewport (keeps dots off the edges)
    spread: { left: [5, 91], top: [8, 88] },
  };

  /* ── vault hover speed-up ──────────────────────────────────────── */
  const stage = document.querySelector('.vault-stage');
  if (stage && typeof stage.querySelectorAll === 'function') {
    const layers = stage.querySelectorAll('.vault, .ring, .core');
    const setRate = (rate) => {
      for (const el of layers) {
        for (const anim of el.getAnimations()) {
          // skip CSS transitions (e.g. the hover glow) — only retime keyframe
          // animations (CSSAnimation exposes animationName)
          if (!('animationName' in anim)) continue;
          anim.playbackRate = rate;
        }
      }
    };

    // 2.5× = the original lively tempo (35s→14s, 22s→9s, 32s→13s, 42s→17s, 9s→3.6s).
    const HOVER_RATE = 2.5;
    stage.addEventListener('pointerenter', () => setRate(HOVER_RATE));
    stage.addEventListener('pointerleave', () => setRate(1));
  }

  /* ── ambient motes ─────────────────────────────────────────────── */
  const motesHost = document.querySelector('.motes');
  if (!motesHost || typeof document.createElement !== 'function') return;

  const rand = (min, max) => min + Math.random() * (max - min);
  const round = (n, places = 1) => Number(n.toFixed(places));

  for (let i = 0; i < MOTE_CONFIG.count; i++) {
    const dot = document.createElement('span');
    const size = round(rand(...MOTE_CONFIG.size), 0);
    dot.style.left = `${round(rand(...MOTE_CONFIG.spread.left), 0)}%`;
    dot.style.top = `${round(rand(...MOTE_CONFIG.spread.top), 0)}%`;
    dot.style.width = `${size}px`;
    dot.style.height = `${size}px`;
    dot.style.animationDuration = `${round(rand(...MOTE_CONFIG.duration))}s`;
    // negative delay → the field starts mid-drift, each dot at its own phase
    dot.style.animationDelay = `-${round(rand(0, MOTE_CONFIG.duration[1]))}s`;
    motesHost.appendChild(dot);
  }
})();
