// crewdocket.com — the only script on the site. Everything works without it;
// it adds three touches: the header's hairline once you scroll, a phone menu
// that closes when you pick something, and sections that ease in.
(function () {
  var root = document.documentElement;
  var reveals = [].slice.call(document.querySelectorAll('.reveal'));

  function show(el) { el.classList.add('in'); }
  function inView(el, slack) {
    var r = el.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    return r.top < vh * (slack || 0.94) && r.bottom > 0;
  }
  function sweep() {
    for (var i = reveals.length - 1; i >= 0; i--) {
      if (inView(reveals[i])) { show(reveals[i]); reveals.splice(i, 1); }
    }
  }

  // What's already on screen is marked shown BEFORE hiding is switched on,
  // so nothing you can see ever blinks out.
  sweep();
  root.classList.add('js');

  // Two ways in, so a section can't be left blank: the observer, and a
  // scroll sweep for anything it misses (a jump to an anchor, a fast fling).
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { show(e.target); io.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.01 });
    reveals.forEach(function (el) { io.observe(el); });
  }
  var ticking = false;
  window.addEventListener('scroll', function () {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(function () { ticking = false; sweep(); });
  }, { passive: true });
  window.addEventListener('hashchange', function () { setTimeout(sweep, 50); });
  // Belt and braces: after the page has settled, nothing in view stays hidden.
  window.addEventListener('load', function () { setTimeout(sweep, 400); });

  // ─── Where this visitor came from, carried to signup ──────────────────
  // Each "Start free" button names itself (?ref=site-hero…). A visitor who
  // ARRIVED with a tag — from a customer's quote page (?ref=made-with-…), a
  // post (?utm_source=reddit), another site — keeps that tag instead, so the
  // platform view counts the channel, not the button. Kept for this visit
  // only (sessionStorage), and only short plain tags.
  (function carrySource() {
    var clean = function (v) { v = String(v || '').trim().toLowerCase().slice(0, 40); return /^[a-z0-9][a-z0-9._-]*$/.test(v) ? v : ''; };
    var keys = ['ref', 'utm_source', 'utm_medium', 'utm_campaign'];
    var src = {};
    try { src = JSON.parse(sessionStorage.getItem('cd:src') || '{}') || {}; } catch (e) { src = {}; }
    var p = new URLSearchParams(location.search);
    var fresh = {};
    keys.forEach(function (k) { var v = clean(p.get(k)); if (v) fresh[k] = v; });
    if (!Object.keys(fresh).length && document.referrer) {
      try {
        var host = new URL(document.referrer).hostname.replace(/^www\./, '');
        if (host && !/(^|\.)crewdocket\.(com|web\.app|firebaseapp\.com)$/.test(host)) fresh.utm_source = clean(host);
      } catch (e) { /* not a URL */ }
    }
    if (Object.keys(fresh).length && !Object.keys(src).length) {
      src = fresh;
      try { sessionStorage.setItem('cd:src', JSON.stringify(src)); } catch (e) { /* no storage */ }
    }
    if (!Object.keys(src).length) return;
    [].slice.call(document.querySelectorAll('a[href^="https://app.crewdocket.com/#/signup"]')).forEach(function (a) {
      var q = new URLSearchParams(a.hash.split('?')[1] || '');
      keys.forEach(function (k) { if (src[k]) q.set(k, src[k]); });
      a.href = 'https://app.crewdocket.com/#/signup?' + q.toString();
    });
  })();

  var head = document.querySelector('.site-head');
  if (head) {
    var onScroll = function () { head.classList.toggle('scrolled', window.scrollY > 8); };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  var menu = document.querySelector('.menu');
  if (menu) {
    menu.addEventListener('click', function (e) {
      if (e.target.closest('.menu-panel a')) menu.removeAttribute('open');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && menu.hasAttribute('open')) {
        menu.removeAttribute('open');
        menu.querySelector('summary').focus();
      }
    });
    document.addEventListener('click', function (e) {
      if (menu.hasAttribute('open') && !menu.contains(e.target)) menu.removeAttribute('open');
    });
    var wide = window.matchMedia('(min-width: 901px)');
    var close = function (m) { if (m.matches) menu.removeAttribute('open'); };
    if (wide.addEventListener) wide.addEventListener('change', close);
  }
})();
