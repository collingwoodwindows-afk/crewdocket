/* CrewDocket marketing site — the entire JavaScript budget.
 *
 * THE RULE (docs/marketing-site.md §4): the page must render completely with
 * JavaScript disabled. Nothing here creates content, reveals content, or
 * changes a claim. If this file fails to load, the page is identical.
 *
 * There is no mobile nav toggle because there is no nav.
 *
 * THREE BLOCKS. The second arrived on 2026-08-02 when close-cta.js was folded
 * in so the home page loads one script instead of two; the third on
 * 2026-08-03:
 *
 *   1. the in-page anchor focus fix
 *   2. the founding-operator ask — endpoint gating, honest submit result
 *   3. the entrance — sections arrive as they scroll into view, once
 *
 * ⚠ NOTHING HERE COMPUTES A NUMBER THAT IS PRINTED ON THE PAGE, and nothing
 *   may. The proof figures in index.html are stamped at BUILD time by
 *   site/scripts/proof-count.mjs and ship static in the HTML. A number
 *   calculated in the visitor's browser is unfalsifiable — it is the exact
 *   shape of the Math.random() live counter this rebuild deleted. If you ever
 *   find yourself writing `textContent = ` against a figure in this file,
 *   stop.
 *
 * No analytics. No counters. No timers.
 *
 * THERE IS NOW ANIMATION, and that line used to say there was none. Block 3
 * fades and lifts each section 10px as it first scrolls into view. It creates
 * no content, reveals no content and changes no claim — every element it
 * touches is fully in the DOM, fully in the accessibility tree, and fully
 * readable to a crawler at every instant, including before the observer ever
 * fires. Turn JavaScript off and the page is byte-for-byte the page it was.
 * That is not a happy accident of the implementation; it is the reason the
 * implementation is shaped the way it is, and the check is in block 3.
 *
 * ── THE PAGE'S INVARIANTS LIVE HERE NOW ──────────────────────────────────
 * site/index.html used to carry ~6KB of HTML comments explaining itself. They
 * were stripped on 2026-08-03: a served page is read by buyers, and internal
 * review notes are not for them. The rules that were load-bearing are these,
 * and they are the whole list:
 *
 *   1. NOT ONE NUMBER ON THAT PAGE IS INVENTED. If a figure cannot be checked
 *      by a stranger, it does not print. That currently admits exactly two:
 *      the automated-check counts, and the number of businesses running on it,
 *      which is one. No ratings, no logos, no testimonials, no outcome stats,
 *      not even softened or "coming soon".
 *   2. The elements carrying data-proof are STAMPED by
 *      site/scripts/proof-count.mjs, which runs every suite and refuses to
 *      write if one fails. Never hand-edit them. Run the script before deploy.
 *      Four keys must exist in the markup: total, suites, smartparse, date.
 *   3. The price is NOT decided. The amount carries data-token, which is what
 *      renders it quiet instead of like a figure. Removing the attribute and
 *      typing the real number are the same edit. Grep for `{{` before deploy.
 *   4. The demo door and the hero demo link stay out until
 *      demo.crewdocket.com resolves. A button that 404s is the same broken
 *      promise as a fabricated statistic.
 *   5. The illustrations are captioned as illustrations in VISIBLE text.
 *      Never present one as a screenshot, and delete them the day real
 *      captures exist.
 *   6. Nothing on that page may exist for CrewDocket's benefit before the
 *      visitor has had something for theirs: no exit modal, no countdown, no
 *      chat widget, no "how did you hear about us", no revenue question.
 *
 * NOTE: site/pricing.html and site/faq.html still load sections/close-cta.js
 * directly, so block 2 exists in two files until someone who owns those two
 * pages repoints them here. Keep the two copies identical, or delete the
 * partial and repoint — do not let them diverge.
 */
(function () {
  'use strict';

  /* In-page anchors move the viewport but not the keyboard, so a screen-
   * reader or keyboard user lands back at the top of the document on the
   * next Tab. Move focus to the target as well as the scroll. Native smooth
   * scrolling and the hash change both still happen — this only adds the
   * focus the browser leaves out. */
  document.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!a) return;

    var id = a.getAttribute('href').slice(1);
    if (!id) return;

    var target = document.getElementById(id);
    if (!target) return;

    // Anything not already focusable becomes focusable once, programmatically.
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }, false);
})();


/* ═══════════════════════════════════════════════════════════════════════════
   BLOCK 2 — the only script on the conversion path. Folded in from
   sections/close-cta.js, 2026-08-02, unchanged in behaviour.

   THE PAGE SHIPS THE WORKING PATH, NOT THE ASPIRATIONAL ONE. In the HTML the
   visible ask is a pre-filled mailto — it works today, works with JavaScript
   disabled, needs no backend, and lands in a mailbox a human reads. The
   six-field form sits next to it with `hidden` on it.

   This block does exactly three things:

   1. REVEALS THE FORM ONLY IF THE LEAD ENDPOINT IS REAL. If the action is
      still the `{{LEAD_ENDPOINT}}` token, the form stays hidden and the
      mailto stays. There is never a moment where a visitor types their
      details into something that cannot deliver them. The page this site
      replaces pointed its CTA at a Cloud Function that returned 404 to every
      request, including the CORS preflight.

   2. SHOWS SUCCESS ONLY ON A RESOLVED 2xx, and a real error otherwise. The
      page this replaces called its success renderer BEFORE the fetch and
      ended the chain with `.catch(function(){})`. Every lead it ever failed
      to deliver was reported to the visitor as a success and to nobody at
      all. Fixing that inversion is the cheapest change on the whole list.

   3. Disables the demo button if the demo URL is still a token, and drops
      honeypot hits. (index.html mounts no demo door yet — demo.crewdocket.com
      does not resolve — so that branch is inert here and live on pricing.html
      and faq.html.)

   No analytics. No session recording. No third-party anything. Nothing here
   observes the visitor — the same promise the page makes in words, kept in
   the one place a technical buyer will check.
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
        /* The whole point of this block. Success is a resolved 2xx and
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


/* ═══════════════════════════════════════════════════════════════════════════
   BLOCK 3 — THE ENTRANCE. Added 2026-08-03.

   Before this, nothing on crewdocket.com moved, ever. Not on scroll, not on
   hover, not on tap. A page where everything is simply already there reads as
   a document; a page where things arrive reads as something a person made.
   That is the whole argument for this block, and it is the only argument —
   there is no engagement metric here and nothing is being measured.

   WHAT IT DOES: 10px up, opacity 0 → 1, 380ms, once. The shape and every
   duration live in styles/carbon.css as tokens (--d-enter, --d-stagger,
   --enter-lift, --ease-enter). This file decides WHEN, never HOW MUCH — a
   magic number in here is a number nobody will find again.

   ── FOUR RULES, AND EACH ONE IS A LINE OF CODE BELOW ─────────────────────

   1. NOTHING IS EVER HIDDEN WITHOUT JAVASCRIPT.
      The CSS that hides a reveal target is nested under `html.reveal-on`, and
      this block is the only thing in the world that sets that class. No
      script — because it failed to load, was blocked, or was switched off —
      means no class, means not one rule matches, means the page renders
      exactly as it always did. The site's first law is that the page is
      complete with JavaScript disabled, and an entrance is precisely the kind
      of feature that gets that law quietly broken.

   2. REDUCED MOTION IS CHECKED BEFORE ANYTHING IS STAMPED.
      Not flattened afterwards — never entered. A visitor who has asked for
      less motion gets the identical page as a visitor with no JavaScript, and
      that page is a finished page rather than a degraded one. If the setting
      is turned on while the page is already open, the listener below drops
      the class and every section snaps to its final state.

   3. NOTHING THAT HAS ALREADY BEEN PAINTED IS TAKEN AWAY.
      This is the failure mode that would make the whole feature worse than
      nothing. `defer` runs after parsing but is NOT guaranteed to run before
      first paint — on a slow connection the browser can paint the document,
      then this script hides half of it, then fades it back in. So every
      target that is already inside the viewport is marked ARRIVED in the same
      synchronous block that adds the class, before the browser gets a chance
      to render anything in between. An element the reader can already see is
      never removed from under them.

   4. ONCE. `unobserve` on first intersection. Scrolling back up and down
      again replays nothing, because the second time you scroll past a section
      you are looking for something, and a thing that fades in while you are
      hunting for it is an obstacle.

   ── ROOTMARGIN IS ZERO ON PURPOSE ────────────────────────────────────────
   The obvious tuning here is a negative bottom margin so a section waits
   until it is properly on screen. It also introduces a hole: an element that
   sits inside that margin at the very end of the document can never cross the
   line, because the page has stopped scrolling — so it stays invisible
   forever, and only on the last screen of the page, which is where the ask
   is. Zero has no hole. It also gives the better behaviour: the fade starts
   as the top edge crosses the fold and has finished long before the reader's
   eye arrives, which is what an entrance is supposed to do. You should notice
   that the page assembles, not watch it assembling.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var root = document.documentElement;

  /* Rule 1's other half: no observer, no entrance. Not a polyfill, not a
     scroll handler — the page without this feature is a good page. */
  if (!('IntersectionObserver' in window) || !window.matchMedia) return;

  /* Rule 2. Checked first, before a single class is written. */
  var quiet = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (quiet.matches) return;

  /* Explicit markers win, so index.html can take over the choreography at any
     time without this file changing. When there are none, fall back to the
     page's own structure: every section below the hero, staggering its own
     children. The hero is excluded by construction — it carries .hero, not
     .section — because the four things above the fold are the four things the
     fold budget was spent on and none of them may be withheld to look clever. */
  var nodes = document.querySelectorAll('[data-reveal], [data-reveal-seq]');
  if (!nodes.length) {
    nodes = document.querySelectorAll('main .section > .wrap');
    for (var n = 0; n < nodes.length; n++) {
      nodes[n].setAttribute('data-reveal-seq', '');
    }
  }
  if (!nodes.length) return;

  var io = new IntersectionObserver(function (entries) {
    for (var i = 0; i < entries.length; i++) {
      if (!entries[i].isIntersecting) continue;
      entries[i].target.classList.add('is-in');
      io.unobserve(entries[i].target);          /* rule 4 */
    }
  }, { rootMargin: '0px', threshold: 0 });

  /* ── THE SYNCHRONOUS BLOCK. Rule 3 lives in the ORDER of these lines. ──
     Everything already on screen is marked arrived FIRST, then the class that
     hides things is added, then the rest is handed to the observer. Because
     no layout or paint can happen between them, an element that was visible
     when this ran is visible in every frame that follows. Reverse the first
     two lines and you get a flash of the whole page disappearing, which is
     the single most common way this effect ships broken. */
  var pending = [];
  var fold = window.innerHeight || root.clientHeight;
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].getBoundingClientRect().top < fold) nodes[i].classList.add('is-in');
    else pending.push(nodes[i]);
  }
  root.classList.add('reveal-on');
  for (var j = 0; j < pending.length; j++) io.observe(pending[j]);

  /* Rule 2, continued: the setting can be turned on with the page already
     open. Drop the class and every section is at its final state on the next
     frame — carbon.css's reduced-motion block also pins them, so this is
     belt and braces on the one thing that must never leave content hidden.
     addListener is the pre-2021 Safari spelling and is kept because a phone
     in a truck is not on the newest iOS. */
  var relax = function () {
    if (!quiet.matches) return;
    io.disconnect();
    root.classList.remove('reveal-on');
  };
  if (quiet.addEventListener) quiet.addEventListener('change', relax);
  else if (quiet.addListener) quiet.addListener(relax);
})();
