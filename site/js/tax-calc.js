// The HST/GST calculator (/hst-gst-calculator). Rates ride on the province
// <option>s, written at build time from the app's own tax table
// (scripts/build-tools.mjs). The arithmetic is plain and testable:
// app/scripts/tax-calc.test.mjs loads this file and runs CDTax.calc.
(function () {
  'use strict';
  var round = function (n) { return Math.round((n + Number.EPSILON) * 100) / 100; };

  /**
   * parts: [{ name, rate }]. mode 'add': amount is before tax; 'remove': the
   * amount already includes tax. Each tax is worked from the price before tax
   * and rounded to the cent, the way an invoice prints it; backing tax out of
   * a total puts any leftover cent on the price before tax.
   */
  function calc(amount, parts, mode) {
    var a = Number(amount);
    if (!isFinite(a) || a < 0) return null;
    var R = parts.reduce(function (s, p) { return s + p.rate; }, 0);
    var base = mode === 'remove' ? round(a / (1 + R)) : round(a);
    var taxes = parts.map(function (p) { return { name: p.name, rate: p.rate, amount: round(base * p.rate) }; });
    var tax = round(taxes.reduce(function (s, t) { return s + t.amount; }, 0));
    var total = round(base + tax);
    if (mode === 'remove' && total !== round(a)) { base = round(base + (round(a) - total)); total = round(a); }
    return { base: base, taxes: taxes, tax: tax, total: total };
  }

  var api = { calc: calc };
  if (typeof window !== 'undefined') window.CDTax = api;
  if (typeof document === 'undefined') return;

  var money = function (n) { return n.toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }).replace('CA$', '$'); };
  var pct = function (r) { return (Math.round(r * 100000) / 1000).toString() + '%'; };

  function wire() {
    var form = document.getElementById('tax-calc');
    if (!form) return;
    var prov = document.getElementById('tc-prov');
    var amt = document.getElementById('tc-amt');
    var pstRow = document.getElementById('tc-pst-row');
    var pst = document.getElementById('tc-pst');
    var pstName = document.getElementById('tc-pst-name');
    var out = document.getElementById('tc-out');

    function parts() {
      var o = prov.options[prov.selectedIndex];
      var list = JSON.parse(o.getAttribute('data-parts') || '[]');
      var pName = o.getAttribute('data-pst');
      var pRate = Number(o.getAttribute('data-pst-rate'));
      pstRow.hidden = !pName;
      if (pName) pstName.textContent = pName + ' ' + pct(pRate);
      if (pName && pst.checked) list.push({ name: pName, rate: pRate });
      return list;
    }
    function render() {
      var p = parts();
      var mode = (form.querySelector('input[name="tc-mode"]:checked') || {}).value || 'add';
      var raw = String(amt.value || '').replace(/[$,\s]/g, '');
      var r = raw === '' ? null : calc(Number(raw), p, mode);
      if (!r) {
        out.innerHTML = '<p class="calc-empty">' + (raw === '' ? 'Put in an amount.' : 'That isn’t an amount.') + '</p>';
        return;
      }
      var rows = ['<div class="calc-line"><span>Before tax</span><b>' + money(r.base) + '</b></div>'];
      r.taxes.forEach(function (t) { rows.push('<div class="calc-line"><span>' + t.name + ' ' + pct(t.rate) + '</span><b>' + money(t.amount) + '</b></div>'); });
      rows.push('<div class="calc-line calc-total"><span>Total</span><b>' + money(r.total) + '</b></div>');
      out.innerHTML = rows.join('');
    }
    form.addEventListener('submit', function (e) { e.preventDefault(); render(); });
    form.addEventListener('input', render);
    form.addEventListener('change', render);
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
