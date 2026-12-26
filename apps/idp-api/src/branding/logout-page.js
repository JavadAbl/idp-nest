/* All-apps logout page progressive enhancement — loaded by logout-page.ts
   as a same-origin script (helmet's default `script-src 'self'` allows it).
   The page is rendered only when the IdP's logout mode is 'all-apps' AND the
   request carried a valid id_token_hint; in that case there is nothing for
   the user to choose, so submit the provider's xsrf form immediately with
   logout=yes.

   The provider's form (id="op.logoutForm") only carries the hidden xsrf
   input — the visible buttons normally supply name="logout" value="yes".
   A programmatic form.submit() submits neither button, so we append the
   hidden logout=yes field first; without it the POST would take the "stay"
   branch instead of ending the session. */
(() => {
  const form = document.getElementById('op.logoutForm');
  if (!form || typeof form.submit !== 'function') return;

  const submit = () => {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'logout';
    input.value = 'yes';
    form.appendChild(input);
    form.submit();
  };

  // The script is deferred, so the form usually exists already; keep the
  // readyState guard for the odd cached/early execution.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', submit, { once: true });
  } else {
    submit();
  }
})();
