/**
 * Logout-page view tests — the branded RP-initiated logout dialog and the
 * post-logout success page (features.rpInitiatedLogout render hooks).
 *
 * These pin the contract oidc-provider's end_session.js depends on:
 * - the provider's xsrf form is embedded VERBATIM (the e2e suite greps
 *   name="xsrf" out of the rendered page and posts it to confirm);
 * - the "yes" button carries name="logout" value="yes" and both buttons
 *   reference the form via form="op.logoutForm" so the flow works with
 *   JS disabled;
 * - the pages carry the login scene (vault + motes host + branding script)
 *   and the brand footer, so sign-out looks like the rest of the IdP.
 */
import { describe, expect, it } from 'vitest';
import { renderLogoutConfirmPage, renderLogoutDonePage } from './logout-page.js';

const HOST = 'sso.corp.local';
const FORM_HTML = '<form id="op.logoutForm" method="post" action="/oidc/session/end/confirm"><input type="hidden" name="xsrf" value="abc123"/></form>';

describe('logout confirm page (logoutSource view)', () => {
  it('embeds the provider xsrf form verbatim', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: null, formHtml: FORM_HTML });
    expect(html).toContain(FORM_HTML);
    expect(html).toMatch(/name="xsrf" value="abc123"/);
  });

  it('submits the embedded form with logout=yes for the confirm button', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: null, formHtml: FORM_HTML, mode: 'choice' });
    // both buttons reference the provider form; "yes" carries the logout pair
    expect(html).toMatch(/form="op\.logoutForm"/g);
    expect(html.match(/form="op\.logoutForm"/g)).toHaveLength(2);
    expect(html).toMatch(/class="btn btn-yes"[^>]*name="logout" value="yes"/);
    // the "stay" button submits WITHOUT the logout pair
    expect(html).toMatch(/class="btn btn-no"[^>]*form="op\.logoutForm"(?! name="logout")/);
  });

  it('names the host the user signs out from', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: null, formHtml: FORM_HTML });
    expect(html).toContain(HOST);
  });

  it('carries the login scene: vault, motes host, branding script, footer', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: 'HR Portal', formHtml: FORM_HTML });
    // the animated vault with the brand logo in its core…
    expect(html).toMatch(/class="vault-stage"/);
    expect(html).toMatch(/class="ring r3"/);
    expect(html).toContain('branding/logo.png?v=');
    // …the motes host the enhancement script fills…
    expect(html).toMatch(/class="motes"/);
    // …the same-origin script (vault hover + motes)…
    expect(html).toMatch(/<script src="[^"]*\/branding\/login-page\.js\?v=[0-9a-f]{8}" defer><\/script>/);
    // …and the brand footer the login page carries.
    expect(html).toMatch(/آتیه‌سازان امید نسل امروز/);
  });

  it('names the requesting client when one is resolved', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: 'HR Portal', formHtml: FORM_HTML });
    expect(html).toContain('HR Portal');
  });

  it('hides the provider form (buttons drive it via the form attribute)', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: null, formHtml: FORM_HTML });
    expect(html).toMatch(/#op\.logoutForm \{ display: none; \}/);
  });

  it('escapes hostile client names', () => {
    const html = renderLogoutConfirmPage({
      host: HOST,
      clientName: '<script>alert(1)</script>',
      formHtml: FORM_HTML,
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('defaults to all-apps mode: single unconditional button, no stay option, no script without id_token_hint', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: null, formHtml: FORM_HTML });
    expect(html).toMatch(/class="btn btn-yes"[^>]*name="logout" value="yes"/);
    expect(html).not.toMatch(/class="btn btn-no"/);
    expect(html).not.toContain('خیر، وارد بمانید');
    expect(html).not.toContain('logout-page.js');
  });

  it('choice mode: both buttons, no auto-submit script', () => {
    const html = renderLogoutConfirmPage({ host: HOST, clientName: null, formHtml: FORM_HTML, mode: 'choice' });
    expect(html).toMatch(/class="btn btn-yes"[^>]*name="logout" value="yes"/);
    expect(html).toMatch(/class="btn btn-no"/);
    expect(html).not.toContain('logout-page.js');
  });

  it('all-apps mode: single unconditional button and no stay option', () => {
    const html = renderLogoutConfirmPage({
      host: HOST,
      clientName: null,
      formHtml: FORM_HTML,
      mode: 'all-apps',
    });
    expect(html).toMatch(/name="logout" value="yes"/);
    expect(html).not.toMatch(/class="btn btn-no"/);
    expect(html).not.toContain('خیر، وارد بمانید');
    expect(html).not.toContain('logout-page.js');
  });

  it('all-apps + autoSubmit: loads the same-origin auto-submit script', () => {
    const html = renderLogoutConfirmPage({
      host: HOST,
      clientName: null,
      formHtml: FORM_HTML,
      mode: 'all-apps',
      autoSubmit: true,
    });
    // same-origin only, and versioned like every /branding URL
    expect(html).toMatch(/<script src="\/branding\/logout-page\.js\?v=[0-9a-f]{8}" defer><\/script>/);
    // still one button for the no-JS fallback
    expect(html).toMatch(/name="logout" value="yes"/);
    expect(html).not.toMatch(/class="btn btn-no"/);
  });

  it('autoSubmit is ignored in choice mode', () => {
    const html = renderLogoutConfirmPage({
      host: HOST,
      clientName: null,
      formHtml: FORM_HTML,
      mode: 'choice',
      autoSubmit: true,
    });
    expect(html).not.toContain('logout-page.js');
    expect(html).toMatch(/class="btn btn-no"/);
  });
});

describe('logout done page (postLogoutSuccessSource view)', () => {
  it('renders the farewell panel without any form (full sign-out)', () => {
    const html = renderLogoutDonePage({ clientName: 'HR Portal', canceled: false });
    // no provider form MARKUP — the shell's #op.logoutForm style rule may
    // exist, but there is nothing to submit on a farewell page.
    expect(html).not.toMatch(/<form[^>]*id="op\.logoutForm"/);
    expect(html).not.toMatch(/<form /);
    expect(html).toMatch(/خروج با موفقیت انجام شد/);
    expect(html).toContain('HR Portal');
    expect(html).not.toMatch(/منصرف شدید/);
    expect(html).toMatch(/بازگشت به صفحهٔ ورود/);
  });

  it('renders the stay-signed-in variant when the user canceled', () => {
    const html = renderLogoutDonePage({ clientName: 'HR Portal', canceled: true });
    expect(html).toMatch(/از خروج منصرف شدید/);
    expect(html).toMatch(/نشست شما در .*HR Portal.* دست نخورده باقی مانده است/);
    expect(html).not.toMatch(/خروج با موفقیت انجام شد/);
    expect(html).toMatch(/بازگشت به سامانه‌ها/);
  });

  it('carries the same scene and links back to the root page', () => {
    const html = renderLogoutDonePage({ clientName: null, canceled: false });
    expect(html).toMatch(/class="vault-stage"/);
    expect(html).toMatch(/class="motes"/);
    expect(html).toMatch(/<a class="btn btn-yes" href="\/">/);
  });

  it('escapes hostile client names on the done page too', () => {
    const html = renderLogoutDonePage({ clientName: '<img src=x onerror=alert(1)>', canceled: false });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x');
  });
});
