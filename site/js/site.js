// crewdocket.com — the only script on the site. Everything works without it;
// it adds three touches: the header's hairline once you scroll, a phone menu
// that closes when you pick something, and sections that ease in.
(function () {
  var root = document.documentElement;

  // Sections already on screen are marked shown before hiding is switched on,
  // so nothing you can already see ever blinks.
  var reveals = [].slice.call(document.querySelectorAll('.reveal'));
  var vh = window.innerHeight || 800;
  reveals.forEach(function (el) {
    if (el.getBoundingClientRect().top < vh * 0.92) el.classList.add('in');
  });
  root.classList.add('js');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    reveals.forEach(function (el) { if (!el.classList.contains('in')) io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('in'); });
  }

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
    window.matchMedia('(min-width: 901px)').addEventListener('change', function (m) {
      if (m.matches) menu.removeAttribute('open');
    });
  }
})();
