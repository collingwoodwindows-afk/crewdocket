/* ═══════════════════════════════════════════════════════════════════════════
   close-cta.js — the only script on the conversion path. ~2 KB.

   THE SOURCE OF THIS PAGE SHIPS THE WORKING PATH, NOT THE ASPIRATIONAL ONE.
   In the HTML, the visible ask is a pre-filled mailto — which works today,
   works with JavaScript disabled, needs no backend, and lands in a mailbox a
   human reads. The six-field form sits next to it with `hidden` on it.

   This file does exactly three things:

   1. REVEALS THE FORM ONLY IF THE LEAD ENDPOINT IS REAL. If the action is
      still the `{{LEAD_ENDPOINT}}` template token, the form stays hidden and
      the mailto stays. There is never a moment where a visitor types their
      details into something that cannot deliver them. The page this site
      replaces pointed its CTA at a Cloud Function that returned 404 to every
      request, including the CORS preflight.

   2. SHOWS SUCCESS ONLY ON A RESOLVED 2xx, and shows a real error otherwise.
      The page this replaces called its success renderer BEFORE the fetch and
      ended the chain with `.catch(function(){})`. Every lead it ever failed
      to deliver was reported to the visitor as a success and to nobody else
      at all. Fixing that inversion is the cheapest change on the whole list.

   3. Disables the demo button if the demo URL is still a token, and drops
      honeypot hits.

   No analytics. No session recording. No third-party anything. Nothing here
   observes the visitor — which is the same promise the page makes in words,
   kept in the one place a technical buyer will check.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* A value is "unset" if it still carries the mustache token from the
     partial, in raw or URL-encoded form. */
  function unset(v) {
    return !v || v.indexOf('{{') !== -1 || v.indexOf('%7B%7B') !== -1;
  }

  /* ─── the demo door ───────────────────────────────────────────────────── */
  var demo = document.querySelector('[data-demo-link]');
  if (demo && unset(demo.getAttribute('href'))) {
    demo.removeAttribute('href');
    demo.setAttribute('role', 'link');
    demo.setAttribute('aria-disabled', 'true');
    demo.textContent = 'Demo not published yet';
  }

  /* ─── the founding-operator ask ───────────────────────────────────────── */
  var form   = document.getElementById('founding-form');
  var mailto = document.getElementById('founding-mailto');
  var okBox  = document.getElementById('founding-ok');
  var errBox = document.getElementById('founding-err');
  if (!form) return;

  var endpoint = form.getAttribute('action');

  /* The endpoint does not exist yet. Leave the mailto in place and leave the
     form hidden. Do not collect what cannot be delivered. */
  if (unset(endpoint)) return;

  /* The endpoint is real: swap the mailto for the structured ask. */
  form.removeAttribute('hidden');
  if (mailto) mailto.setAttribute('hidden', '');

  var busy = false;
  var LABEL = 'Get the founding-operator price';

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;

    var data = new FormData(form);

    /* Honeypot. A person never fills this. Fail identically to a success so a
       bot learns nothing from the difference. */
    if (String(data.get('company_url') || '').trim() !== '') {
      form.setAttribute('hidden', '');
      if (okBox) okBox.removeAttribute('hidden');
      return;
    }

    var btn = form.querySelector('button[type="submit"]');
    busy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    if (errBox) errBox.setAttribute('hidden', '');

    var payload = {};
    data.forEach(function (value, key) {
      if (key === 'company_url') return;
      payload[key] = String(value).slice(0, 500);
    });

    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        /* The whole point of this file. Success is a resolved 2xx and
           nothing else. */
        if (!res.ok) throw new Error('HTTP ' + res.status);
        form.setAttribute('hidden', '');
        if (okBox) {
          okBox.removeAttribute('hidden');
          okBox.setAttribute('tabindex', '-1');
          okBox.focus();
        }
      })
      .catch(function () {
        busy = false;
        if (btn) { btn.disabled = false; btn.textContent = LABEL; }
        if (errBox) errBox.removeAttribute('hidden');
      });
  });
})();
