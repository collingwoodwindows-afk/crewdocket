// The job price calculator (/job-price-calculator): what a job costs you and
// what to quote for the margin you want. Plain arithmetic, testable in node:
// app/scripts/tax-calc.test.mjs loads this file and runs CDJob.calc.
(function () {
  'use strict';
  var round = function (n) { return Math.round((n + Number.EPSILON) * 100) / 100; };
  var num = function (v) { var n = Number(String(v == null ? '' : v).replace(/[$,%\s]/g, '')); return isFinite(n) ? n : NaN; };

  /**
   * crew people × (on-site + travel hours) × pay an hour = labour;
   * + materials and dump fees = direct cost; + overhead % = cost;
   * price = cost ÷ (1 − margin %), so the margin is a share of the price.
   */
  function calc(i) {
    var crew = num(i.crew), hours = num(i.hours), travel = num(i.travel || 0), pay = num(i.pay);
    var materials = num(i.materials || 0), overhead = num(i.overhead || 0) / 100, margin = num(i.margin || 0) / 100;
    if ([crew, hours, travel, pay, materials, overhead, margin].some(function (n) { return !isFinite(n) || n < 0; })) return null;
    if (!(crew > 0) || !(hours > 0) || margin >= 1) return null;
    var crewHours = crew * (hours + travel);
    var labour = round(crewHours * pay);
    var direct = round(labour + materials);
    var cost = round(direct * (1 + overhead));
    var price = round(cost / (1 - margin));
    var profit = round(price - cost);
    return { crewHours: round(crewHours), labour: labour, materials: round(materials), overheadAmount: round(cost - direct), cost: cost, price: price, profit: profit, perCrewHour: round(price / crewHours) };
  }

  var api = { calc: calc };
  if (typeof window !== 'undefined') window.CDJob = api;
  if (typeof document === 'undefined') return;

  var money = function (n) { return n.toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }).replace('CA$', '$'); };

  function wire() {
    var form = document.getElementById('job-calc');
    if (!form) return;
    var out = document.getElementById('jc-out');
    var val = function (id) { return document.getElementById(id).value; };
    function render() {
      var r = calc({ crew: val('jc-crew'), hours: val('jc-hours'), travel: val('jc-travel'), pay: val('jc-pay'), materials: val('jc-materials'), overhead: val('jc-overhead'), margin: val('jc-margin') });
      if (!r) { out.innerHTML = '<p class="calc-empty">Fill in the crew, the hours and the pay — the margin has to be under 100%.</p>'; return; }
      out.innerHTML = [
        '<div class="calc-line"><span>Crew time · ' + r.crewHours + ' h</span><b>' + money(r.labour) + '</b></div>',
        '<div class="calc-line"><span>Materials and dump fees</span><b>' + money(r.materials) + '</b></div>',
        '<div class="calc-line"><span>Overhead</span><b>' + money(r.overheadAmount) + '</b></div>',
        '<div class="calc-line"><span>What the job costs you</span><b>' + money(r.cost) + '</b></div>',
        '<div class="calc-line calc-total"><span>Quote, before tax</span><b>' + money(r.price) + '</b></div>',
        '<div class="calc-line"><span>Profit</span><b>' + money(r.profit) + '</b></div>',
        '<div class="calc-line"><span>Per crew-hour</span><b>' + money(r.perCrewHour) + '</b></div>'
      ].join('');
    }
    form.addEventListener('submit', function (e) { e.preventDefault(); render(); });
    form.addEventListener('input', render);
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
