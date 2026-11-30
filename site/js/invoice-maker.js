// Free invoice maker (crewdocket.com/free-invoice-maker). Everything stays in
// this browser: the business details and next invoice number are remembered in
// localStorage; nothing is sent anywhere.
(function () {
  'use strict';
  var form = document.getElementById('inv-form');
  var paper = document.getElementById('inv-paper');
  if (!form || !paper) return;
  var KEY = 'cd.invoiceMaker.v1';
  var $ = function (id) { return document.getElementById(id); };
  var linesEl = $('iv-lines');
  var BIZ_FIELDS = ['iv-biz', 'iv-bphone', 'iv-bemail', 'iv-baddr', 'iv-bn', 'iv-notes', 'iv-prov', 'iv-due'];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function num(v) { var n = parseFloat(String(v || '').replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; }
  function money(n) { return '$' + (Math.round(n * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function longDate(iso) { if (!iso) return ''; var p = iso.split('-'); var d = new Date(+p[0], +p[1] - 1, +p[2]); return d.toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' }); }
  function addDays(iso, n) { var p = iso.split('-'); var d = new Date(+p[0], +p[1] - 1, +p[2] + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { return {}; } }
  function save(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (_) {} }

  function addLine(desc, qty, rate) {
    var row = document.createElement('div');
    row.className = 'inv-line';
    row.innerHTML = '<input type="text" aria-label="What was done" placeholder="Exterior window cleaning" value="' + esc(desc || '') + '">' +
      '<input type="text" aria-label="Quantity" inputmode="decimal" placeholder="1" value="' + esc(qty == null ? '1' : qty) + '">' +
      '<input type="text" aria-label="Price each" inputmode="decimal" placeholder="0.00" value="' + esc(rate || '') + '">' +
      '<button type="button" class="x" aria-label="Remove line">×</button>';
    row.querySelector('.x').addEventListener('click', function () { row.remove(); if (!linesEl.children.length) addLine(); render(); });
    linesEl.appendChild(row);
  }

  function taxParts() {
    var opt = $('iv-prov').selectedOptions[0];
    if (!opt || !opt.value) return [];
    try { return JSON.parse(opt.getAttribute('data-parts') || '[]'); } catch (_) { return []; }
  }

  function render() {
    var lines = [].map.call(linesEl.children, function (r) {
      var i = r.querySelectorAll('input');
      return { d: i[0].value.trim(), q: num(i[1].value || 1), r: num(i[2].value) };
    }).filter(function (l) { return l.d || l.r; });
    var sub = lines.reduce(function (s, l) { return s + l.q * l.r; }, 0);
    var taxes = taxParts().map(function (p) { return { name: p.name, rate: p.rate, amt: Math.round(sub * p.rate * 100) / 100 }; });
    var total = sub + taxes.reduce(function (s, t) { return s + t.amt; }, 0);
    var date = $('iv-date').value || today();
    var dueDays = +$('iv-due').value;
    var due = dueDays ? longDate(addDays(date, dueDays)) : 'On receipt';
    var v = function (id) { return esc($(id).value.trim()); };
    var bn = v('iv-bn');
    paper.innerHTML =
      '<div class="top"><div><h3>' + (v('iv-biz') || 'Your business') + '</h3>' +
      '<div class="muted">' + [v('iv-baddr'), v('iv-bphone'), v('iv-bemail')].filter(Boolean).join('<br>') + '</div>' +
      (bn ? '<div class="muted">GST/HST # ' + bn + '</div>' : '') + '</div>' +
      '<div><div class="title">INVOICE</div><div class="muted" style="text-align:right">#' + (v('iv-num') || '1001') + '<br>' + esc(longDate(date)) + '<br>Due: ' + esc(due) + '</div></div></div>' +
      '<div><div class="muted">Bill to</div><strong>' + (v('iv-cname') || 'Customer name') + '</strong><div class="muted">' + [v('iv-caddr'), v('iv-cemail')].filter(Boolean).join('<br>') + '</div></div>' +
      '<table><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Amount</th></tr></thead><tbody>' +
      (lines.length ? lines.map(function (l) { return '<tr><td>' + esc(l.d) + '</td><td class="num">' + l.q + '</td><td class="num">' + money(l.r) + '</td><td class="num">' + money(l.q * l.r) + '</td></tr>'; }).join('') : '<tr><td colspan="4" class="muted">Add what you did on the left.</td></tr>') +
      '</tbody></table>' +
      '<div class="totals"><div><span>Subtotal</span><span>' + money(sub) + '</span></div>' +
      taxes.map(function (t) { return '<div><span>' + esc(t.name) + ' (' + Math.round(t.rate * 100000) / 1000 + '%)</span><span>' + money(t.amt) + '</span></div>'; }).join('') +
      '<div class="grand"><span>Total due</span><span>' + money(total) + ' CAD</span></div></div>' +
      ($('iv-notes').value.trim() ? '<div class="notes">' + v('iv-notes') + '</div>' : '') +
      '<div class="made">Made free at crewdocket.com</div>';
    var keep = load();
    BIZ_FIELDS.forEach(function (id) { keep[id] = $(id).value; });
    keep.lastNum = $('iv-num').value;
    save(keep);
  }

  // Restore the business, number the next invoice.
  var saved = load();
  BIZ_FIELDS.forEach(function (id) { if (saved[id] != null && saved[id] !== '') $(id).value = saved[id]; });
  $('iv-num').value = saved.lastNum ? String(saved.lastNum) : '1001';
  $('iv-date').value = today();
  addLine();

  form.addEventListener('input', render);
  form.addEventListener('change', render);
  $('iv-add').addEventListener('click', function () { addLine(); render(); linesEl.lastChild.querySelector('input').focus(); });
  $('iv-print').addEventListener('click', function () { render(); window.print(); });
  $('iv-next').addEventListener('click', function () {
    var n = parseInt($('iv-num').value, 10);
    $('iv-num').value = isFinite(n) ? String(n + 1) : $('iv-num').value;
    ['iv-cname', 'iv-caddr', 'iv-cemail'].forEach(function (id) { $(id).value = ''; });
    linesEl.innerHTML = ''; addLine();
    $('iv-date').value = today();
    render();
    $('iv-cname').focus();
  });
  render();
})();
