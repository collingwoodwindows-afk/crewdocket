// crewdocket.com: the phone menu, the docket you peel, and the small things that
// answer when you touch them. The page reads fine without any of it.
(function () {
  'use strict';
  var d = document, $ = function (s, r) { return (r || d).querySelector(s); }, $$ = function (s, r) { return [].slice.call((r || d).querySelectorAll(s)); };
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ── Menu ──
  var mb = $('.menu-b'), menu = $('#menu');
  if (mb && menu) {
    var setMenu = function (open) { menu.hidden = !open; mb.setAttribute('aria-expanded', open); mb.firstChild.textContent = open ? 'Close' : 'Menu'; };
    mb.addEventListener('click', function () { setMenu(menu.hidden); });
    menu.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
    window.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); mb.focus(); } });
    d.addEventListener('click', function (e) { if (!menu.hidden && !e.target.closest('.top')) setMenu(false); });
    window.matchMedia('(min-width: 900px)').addEventListener('change', function (m) { if (m.matches) setMenu(false); });
  }

  // ── Where this visitor came from, carried to signup (kept for this visit only) ──
  (function () {
    var clean = function (v) { v = String(v || '').trim().toLowerCase().slice(0, 40); return /^[a-z0-9][a-z0-9._-]*$/.test(v) ? v : ''; };
    var keys = ['ref', 'utm_source', 'utm_medium', 'utm_campaign'], src = {}, fresh = {}, p = new URLSearchParams(location.search);
    try { src = JSON.parse(sessionStorage.getItem('cd:src') || '{}') || {}; } catch (e) { src = {}; }
    keys.forEach(function (k) { var v = clean(p.get(k)); if (v) fresh[k] = v; });
    if (!Object.keys(fresh).length && d.referrer) { try { var h = new URL(d.referrer).hostname.replace(/^www\./, ''); if (h && !/(^|\.)crewdocket\.(com|web\.app|firebaseapp\.com)$/.test(h)) fresh.utm_source = clean(h); } catch (e) { /* not a URL */ } }
    if (Object.keys(fresh).length && !Object.keys(src).length) { src = fresh; try { sessionStorage.setItem('cd:src', JSON.stringify(src)); } catch (e) { /* no storage */ } }
    if (!Object.keys(src).length) return;
    $$('a[href^="https://app.crewdocket.com/#/signup"]').forEach(function (a) { var q = new URLSearchParams(a.hash.split('?')[1] || ''); keys.forEach(function (k) { if (src[k]) q.set(k, src[k]); }); a.href = 'https://app.crewdocket.com/#/signup?' + q.toString(); });
  })();

  // ── Copy buttons ──
  d.addEventListener('click', function (e) {
    var b = e.target.closest('[data-copy-text]'); if (!b) return;
    var was = b.getAttribute('data-label') || b.textContent; b.setAttribute('data-label', was);
    if (navigator.clipboard) navigator.clipboard.writeText(b.getAttribute('data-copy-text')).catch(function () {});
    b.textContent = 'Copied'; clearTimeout(b._t); b._t = setTimeout(function () { b.textContent = was; }, 1800);
  });

  // ── The docket: three sheets, peeled from the bottom right corner ──
  $$('.pad').forEach(function (pad) {
    var ORDER = ['office', 'customer', 'crew'], leaves = ORDER.map(function (k) { return $('.leaf[data-copy=' + k + ']', pad); });
    var tabs = ORDER.map(function (k) { return $('.route [data-go=' + k + ']', pad); }), say = $('.pad-say', pad), corner = $('.corner', pad), route = $('.route', pad);
    var at = 0, t = [0, 0, 1], raf = 0, REST = .032; t = [REST, REST, 0];
    var seat = function () { corner.style.bottom = (pad.getBoundingClientRect().bottom - leaves[0].getBoundingClientRect().bottom - 12) + 'px'; };

    // Fold the sheet so its bottom right corner sits at P. Everything past the crease is cut away,
    // and the flap is that same piece mirrored over the crease.
    function fold(leaf, px, py) {
      var s = leaf.firstElementChild, f = leaf.lastElementChild, W = leaf.offsetWidth, H = leaf.offsetHeight, nx = px - W, ny = py - H, L = Math.hypot(nx, ny);
      if (L < 2) { leaf.classList.remove('fold'); s.style.clipPath = ''; return; }
      nx /= L; ny /= L; var mx = (W + px) / 2, my = (H + py) / 2, box = [[0, 0], [W, 0], [W, H], [0, H]];
      var side = function (p) { return (p[0] - mx) * nx + (p[1] - my) * ny; };
      var cut = function (sign) { var out = []; box.forEach(function (a, i) { var b = box[(i + 1) % 4], da = side(a) * sign, db = side(b) * sign; if (da >= 0) out.push(a); if (da * db < 0) { var k = da / (da - db); out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]); } }); return out.length ? 'polygon(' + out.map(function (p) { return p[0].toFixed(1) + 'px ' + p[1].toFixed(1) + 'px'; }).join(',') + ')' : 'polygon(0 0,0 0,0 0)'; };
      leaf.classList.add('fold'); s.style.clipPath = cut(1); f.style.clipPath = cut(-1);
      var k = 2 * (mx * nx + my * ny); f.style.transform = 'matrix(' + [1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * ny, 1 - 2 * ny * ny, k * nx, k * ny].map(function (v) { return v.toFixed(5); }).join(',') + ')';
      var ang = Math.atan2(-nx, ny), len = Math.abs(W * Math.sin(ang)) + Math.abs(H * Math.cos(ang)); f.style.setProperty('--a', (ang * 180 / Math.PI).toFixed(1) + 'deg'); f.style.setProperty('--s', ((((mx - W / 2) * -nx + (my - H / 2) * -ny) / len + .5) * 100).toFixed(2) + '%');
    }
    function put(i) {
      var leaf = leaves[i], v = t[i], W = leaf.offsetWidth, H = leaf.offsetHeight; leaf.classList.toggle('off', v >= 1);
      if (v >= 1) return; leaf.style.opacity = v > .55 ? Math.max(0, 1 - (v - .55) / .4) : ''; fold(leaf, W - 1.95 * W * Math.pow(v, .86), H - 1.95 * H * Math.pow(v, 1.1));
    }
    function run(goal, then) {
      cancelAnimationFrame(raf); var from = t.slice(), t0 = performance.now(), D = 620;
      if (calm.matches || d.hidden) { t = goal.slice(); t.forEach(function (_, i) { put(i); }); if (then) then(); return; }
      raf = requestAnimationFrame(function step(now) { var more = false; goal.forEach(function (g, i) { var x = Math.min(1, Math.max(0, (now - t0 - (g > from[i] ? i : 1 - i) * 110) / D)); t[i] = from[i] + (g - from[i]) * (x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2); if (x < 1) more = true; put(i); }); if (more) raf = requestAnimationFrame(step); else if (then) then(); });
    }
    function show(k, focus) {
      at = ORDER.indexOf(k); run([at > 0 ? 1 : REST, at > 1 ? 1 : REST, 0]);
      tabs.forEach(function (b, i) { b.setAttribute('aria-selected', i === at); b.tabIndex = i === at ? 0 : -1; leaves[i].firstElementChild.inert = i !== at; }); corner.hidden = at === 2; if (focus) tabs[at].focus();
    }
    $$('[data-go]').forEach(function (b) { if (b.closest('.pad') === pad || b.closest('.hero')) b.addEventListener('click', function () { show(b.getAttribute('data-go')); if (!b.closest('.pad') && pad.getBoundingClientRect().bottom > innerHeight * 1.25) pad.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' }); }); });
    route.addEventListener('keydown', function (e) { var n = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: 2 }[e.key]; if (n == null) return; e.preventDefault(); show(ORDER[(n + 3) % 3], true); });

    // Drag the corner
    var grab = null;
    corner.addEventListener('pointerdown', function (e) { grab = leaves[at]; corner.setPointerCapture(e.pointerId); cancelAnimationFrame(raf); corner._moved = false; });
    corner.addEventListener('pointermove', function (e) { if (!grab) return; var r = grab.getBoundingClientRect(), x = Math.min(r.width - 14, e.clientX - r.left), y = Math.min(r.height - 12, e.clientY - r.top); corner._moved = true; fold(grab, x, y); corner._d = Math.hypot(r.width - x, r.height - y) / Math.hypot(r.width, r.height); });
    var drop = function () { if (!grab) return; grab = null; var far = corner._moved ? corner._d : 1; t[at] = Math.min(.5, Math.max(REST, (corner._moved ? corner._d : REST) / 1.95)); if (far > .26) show(ORDER[at + 1]); else show(ORDER[at]); };
    corner.addEventListener('pointerup', drop); corner.addEventListener('pointercancel', drop);

    // What one person does shows on everyone's copy
    var SAY = ['Try it. Peel to the customer’s copy and say yes for her.', 'It came through on the office copy. Book it.', 'And it’s on the crew’s. Head out there.', 'The office can see that. Do the job and mark it done.', 'That made the bill. It’s on her copy, and the office can mark it paid.', 'Paid, on all three.'];
    function state(n) {
      pad.setAttribute('data-state', n); $$('[data-when]', pad).forEach(function (e) { e.hidden = e.getAttribute('data-when').split(' ').indexOf(String(n)) < 0; });
      $$('.stamps .stamp', pad).forEach(function (s) { s.classList.toggle('on', +s.getAttribute('data-at') <= n); }); say.textContent = SAY[n];
      if (n === 5) { var b = d.createElement('button'); b.type = 'button'; b.textContent = 'Start again'; b.addEventListener('click', function () { state(0); show('office', true); }); say.append(' ', b); }
    }
    var NEXT = { 1: 'office', 2: 'crew', 4: 'customer' }, turn;
    pad.addEventListener('click', function (e) { var b = e.target.closest('[data-do]'); if (!b) return; var n = +b.getAttribute('data-do'); state(n); clearTimeout(turn); if (NEXT[n]) turn = setTimeout(function () { show(NEXT[n], true); }, 1050); else tabs[at].focus({ preventScroll: true }); });
    route.addEventListener('click', function () { clearTimeout(turn); });
    var fit = function () { seat(); if (!grab) t.forEach(function (_, i) { put(i); }); }; show('office'); cancelAnimationFrame(raf); t = [REST, REST, 0]; fit(); if ('ResizeObserver' in window) new ResizeObserver(fit).observe(leaves[0]); else window.addEventListener('resize', fit);
  });

  // ── Seen once ──
  var once = function (el, cb, m) { if (!el) return; if (!('IntersectionObserver' in window)) return cb(); var o = new IntersectionObserver(function (es) { if (es.some(function (e) { return e.isIntersecting; })) { o.disconnect(); cb(); } }, { rootMargin: m || '0px 0px -28% 0px' }); o.observe(el); };
  once($('#read'), function () { $('#read').classList.add('go'); });
  var ok = $('#slip-ok'); if (ok) ok.addEventListener('click', function () { $('#read').classList.add('go'); ok.textContent = 'Booked for Thursday at 1:00'; ok.disabled = true; ok.style.cssText = 'background:transparent;border-color:var(--green-2);color:var(--green-2)'; var n = $('.needs'); if (n) n.textContent = 'You said OK'; });

  // ── The docket that follows you down the page ──
  var life = $('#life'); if (life) {
    var stages = $$('.stage', life), marks = $$('.pin [data-at]', life), now = 0;
    var look = function () { var y = innerHeight * .62, n = 0; stages.forEach(function (s) { if (s.getBoundingClientRect().top < y) n = +s.getAttribute('data-stage'); }); if (n === now) return; now = n; marks.forEach(function (m) { var a = +m.getAttribute('data-at'); m.classList.toggle('on', a <= n); m.classList.toggle('was', a < n); }); };
    var q = 0; window.addEventListener('scroll', function () { if (!q) q = requestAnimationFrame(function () { q = 0; look(); }); }, { passive: true }); look();
  }
  var money = function (n) { return '$' + n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var pick = $('#pick'); if (pick) pick.addEventListener('change', function () { var s = 0; $$('input:checked', pick).forEach(function (i) { s += +i.value; }); $('#pick-out').textContent = 'Accept ' + money(Math.round(s * 113) / 100); });
  var mv = $('#move'); if (mv) { var back = false; mv.addEventListener('click', function () { var a = $('[data-d=thu] ul'), b = $('[data-d=fri] ul'), from = back ? b : a, to = back ? a : b; while (from.firstChild) to.appendChild(from.firstChild); back = !back; mv.textContent = back ? 'Put them back' : 'Move Thursday to Friday'; $('.scr-by', mv.parentNode).textContent = back ? 'Moved. Same times, same crew, and three texts are written.' : 'Three jobs are in the rain.'; var p = $('.pin-day'); if (p) p.textContent = back ? 'Friday, 1:00 pm' : 'Thursday, 1:00 pm'; }); }
  var ch = $('#chores'); if (ch) ch.addEventListener('click', function (e) { var b = e.target.closest('[data-done]'); if (!b) return; var li = b.closest('li'), p = $('p', li); li.classList.add('ok'); p.lastChild.textContent = b.getAttribute('data-done'); b.remove(); p.tabIndex = -1; p.focus({ preventScroll: true }); var n = $$('[data-done]', ch).length; $('#left').textContent = n ? n + ' left' : 'All clear'; });
  var tl = $('#tr-list'); if (tl) { var see = function (e) { var a = e.target.closest('a[data-t]'); if (!a) return; var k = a.getAttribute('data-t'); $$('a', tl).forEach(function (x) { x.classList.toggle('on', x === a); }); $$('.book ul').forEach(function (u) { u.hidden = u.getAttribute('data-t') !== k; }); $('#book-n').textContent = a.textContent; }; tl.addEventListener('mouseover', see); tl.addEventListener('focusin', see); }
})();
