// Counts this page view on crewdocket.com: no cookies, no personal data.
// Sends the page, the site the visitor came from (host only), any ad or link
// tag, and whether it is the first page of their visit. See functions/visit-fns.js.
(function () {
  try {
    var first = !sessionStorage.getItem('cd_visit');
    if (first) sessionStorage.setItem('cd_visit', '1');
    var q = new URLSearchParams(location.search), ref = '';
    try { ref = document.referrer ? new URL(document.referrer).hostname : ''; } catch (e) {}
    if (ref === location.hostname) ref = '';
    var src = q.get('utm_source') || q.get('ref') || '';
    var img = new Image(1, 1);
    img.src = '/hit?p=' + encodeURIComponent(location.pathname) + '&r=' + encodeURIComponent(ref) +
      '&s=' + encodeURIComponent(src) + '&c=' + encodeURIComponent(q.get('utm_campaign') || '') + '&n=' + (first ? 1 : 0);
  } catch (e) {}
})();
