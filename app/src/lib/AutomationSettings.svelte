<script module>
  // ═════════════════════════════════════════════════════════════════════════
  // AutomationSettings — the control plane for every automatic message.
  //
  // ─── WHAT THIS IS, AND WHAT IT DELIBERATELY IS NOT ───────────────────────
  // This screen does NOT send anything, and nothing it saves sends anything.
  //
  // The app operates under a standing no-auto-fire covenant. The scheduled
  // function that used to sweep threads and text customers was DELETED on
  // 2026-05-27 (functions/index.js ~line 568: `fireScheduledSends` — removed,
  // deliberately not exported so a blanket `firebase deploy --only functions`
  // cannot silently recreate the every-5-minute cron). SendComposer carries the
  // matching honesty contract in its own header. Every SMS this business sends
  // today leaves because a human pressed a button.
  //
  // So what this screen builds is the DIAL BOARD, not the engine. It lets the
  // owner state, precisely and in advance, exactly what he would want automated
  // and on what timing — so that if a scheduler is ever armed, it is armed to a
  // specification he wrote and can read back, not to a developer's guess. Every
  // rule ships OFF. Turning one on records an intent; it does not create a send.
  //
  // The UI must never imply otherwise. A rule that is switched on reads
  // "Set · dormant", never "Live". There is no green state available on this
  // screen, and that is on purpose — green would be a lie until a scheduler
  // exists.
  //
  // ─── THE NON-NEGOTIABLE INVARIANT ────────────────────────────────────────
  // Changing a setting must never retro-shift history. Nothing on this screen
  // is an input to any money calculation: no resolver here is read by pay.js,
  // format.js or store.svelte.js, and jobCut()'s precedence chain
  // (cleanerPayoutOverride > bad-snapshot guard > cleanerPayout snapshot >
  // live pct) is untouched and must stay that way. The two smartParse dials at
  // the bottom change how a conversation is READ going forward; they cannot
  // move a dollar.
  //
  // ─── WHY THE STORAGE LAYER IS LOCAL ──────────────────────────────────────
  // settings.svelte.js is the app's settings layer and this file follows its
  // laws exactly: canonical units, fail-closed coercion, override-or-compiled-
  // default resolvers, a transactional whole-map rebuild through patchData.
  // It does NOT use saveSetting()/resetSetting() for one concrete reason:
  // manifestFor() only recognises paths declared in SETTINGS_SPECS /
  // SETTINGS_COLLECTIONS, and `automation.*` is in neither. Calling saveSetting
  // on an automation path throws `Unknown setting`. Rather than reach into a
  // file this change does not own, the manifest + coercion + writer for the
  // automation namespace live here, mirroring that contract line for line.
  //   → If automation paths are ever folded into SETTINGS_SPECS, delete the
  //     writer below and point everything at saveSetting(). Nothing else in
  //     this file would need to change.
  //
  // ─── WHY AUTOMATION KEEPS ITS OWN CHANGE LOG ─────────────────────────────
  // settings.auditLog is the MONEY audit trail, capped at 200 entries inside a
  // single 1 MiB Firestore document. Toggles on this screen are cheap and
  // frequent; pay-rate changes are rare and precious. Sharing one capped array
  // would let an afternoon of flipping switches evict "changed Duk's rate from
  // 30% to 35%" out the bottom. So automation changes append to their own
  // capped log at `settings.automation.log` and never touch `auditLog`.
  // `updatedAt` / `updatedBy` at the settings root are still stamped, because
  // they truthfully mean "settings were last touched".
  //
  // ─── STORAGE SHAPE ───────────────────────────────────────────────────────
  //   cwc/data → settings.automation: {
  //     reminder:     { enabled, leadHours, template },
  //     invoiceChase: { enabled,
  //                     r1: { enabled, afterDays, template },
  //                     r2: { … }, r3: { … } },
  //     review:       { enabled, delayHours, template },
  //     rebook:       { enabled, cadenceMultiplier, template },
  //     leadFollowUp: { enabled, afterDays, template },
  //     guards:       { quietEnabled, quietStartHour, quietEndHour,
  //                     capEnabled, dailyCap },
  //     insight:      { maxAgeDays, minConfidence },
  //     log:          [ { at, by, path, label, from, to } ]   // capped
  //   }
  //
  // Sparse by design — a key exists only where the owner deliberately set one,
  // and an empty map means every default below is in force.
  //
  // THE CHASE LADDER IS NOT AN ARRAY. Firestore writes here are
  // set(…, { merge: true }), which deep-merges maps but REPLACES arrays
  // wholesale — and the reset convention is an explicit `null` at a leaf path,
  // which an array index cannot express. Three fixed keys (r1/r2/r3) keep every
  // rung independently settable and independently resettable.
  // ═════════════════════════════════════════════════════════════════════════

  import { store, patchData, viewerName, isAdminView } from './store.svelte.js';
  import { getTemplates } from './comms.svelte.js';
  import { INSIGHT_DEFAULTS } from './comms/smartParse.js';
  import { staleLeadDays, overdueCadenceMultiplier } from './settings.svelte.js';

  // Cap for `settings.automation.log`. Deliberately smaller than the money
  // trail's 200: an automation entry answers "did I change this recently",
  // not "what was this crew member promised in April".
  export const AUTOMATION_LOG_MAX = 60;

  // ── Path helpers ─────────────────────────────────────────────────────────
  // Local copies of settings.svelte.js's helpers (that module does not export
  // them). Same behaviour, same prototype-pollution guard. Every path this file
  // writes is a compiled literal from the manifest below — never user input —
  // but the guard stays, because "it can't reach here today" is how it reaches
  // here tomorrow.
  const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

  function splitPath(path) {
    return String(path || '').split('.').filter(Boolean);
  }

  function plainObject(v) {
    if (v && typeof v === 'object' && !Array.isArray(v)) return { ...v };
    return {};
  }

  function getPath(obj, path) {
    let cur = obj;
    for (const key of splitPath(path)) {
      if (cur == null || typeof cur !== 'object') return undefined;
      if (FORBIDDEN_KEYS.has(key)) return undefined;
      if (!Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
      cur = cur[key];
    }
    return cur;
  }

  /** Immutably set a dotted path, cloning only the nodes along the way. */
  function setPath(obj, path, value) {
    const parts = splitPath(path);
    if (parts.length === 0) throw new Error('setPath: empty path');
    const root = plainObject(obj);
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i];
      if (FORBIDDEN_KEYS.has(key)) throw new Error(`setPath: forbidden key "${key}"`);
      cur[key] = plainObject(cur[key]);
      cur = cur[key];
    }
    const last = parts[parts.length - 1];
    if (FORBIDDEN_KEYS.has(last)) throw new Error(`setPath: forbidden key "${last}"`);
    cur[last] = value;
    return root;
  }

  /** The live settings map — always a plain object, even mid-load or corrupt. */
  function settingsDoc() {
    const s = store.settings;
    return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {};
  }

  // ── Coercion ─────────────────────────────────────────────────────────────
  // The contract is absolute and identical to settings.svelte.js: anything
  // missing, mistyped, or out of range returns null, and the caller substitutes
  // the compiled default. A corrupt value in Firestore can only ever leave the
  // app on its shipped behaviour.

  /**
   * Strict numeric parse. NOT Number(v): JavaScript turns '', [], null and
   * false all into 0, and 0 is a legitimate value for an hour-of-day and a
   * confidence floor — so a bare Number() would let an emptied input box set
   * quiet hours to midnight-to-midnight without ever failing validation.
   */
  function toFiniteNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string') {
      const s = v.trim();
      if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;   // no '', '0x10', '1e5', 'Infinity'
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  /**
   * A whole number in [min,max].
   * Integral-but-imprecise input (24.0000000001 out of a stepper) snaps to 24;
   * genuinely fractional input (2.5 days) is refused rather than silently
   * rounded — "every 2 or 3 days" is not a schedule anyone chose.
   */
  function coerceWhole(v, min, max) {
    const n = toFiniteNumber(v);
    if (n == null) return null;
    const r = Math.round(n);
    if (Math.abs(n - r) > 1e-9) return null;
    if (r < min || r > max) return null;
    return r;
  }

  /** A ratio in [min,max], 2dp. */
  function coerceRatio(v, min, max) {
    const n = toFiniteNumber(v);
    if (n == null || n < min || n > max) return null;
    return Math.round(n * 100) / 100;
  }

  /**
   * A fraction 0..1, 4dp — the confidence floor.
   * Rounded so a UI doing `parseInt(input) / 100` cannot persist float dust
   * (55/100 → 0.5500000000000001) into a comparison that runs per inbox row.
   */
  function coerceFraction(v) {
    const n = toFiniteNumber(v);
    if (n == null || n < 0 || n > 1) return null;
    return Math.round(n * 1e4) / 1e4;
  }

  /** Strict boolean-ish. Mirrors settings.svelte.js coerceToggle. */
  function coerceToggle(v) {
    if (v === true || v === false) return v;
    if (v === 1 || v === 0) return v === 1;
    const s = String(v ?? '').trim().toLowerCase();
    if (s === 'true') return true;
    if (s === 'false') return false;
    return null;
  }

  /**
   * A template key that still exists.
   *
   * Fails closed against the live template list, not a hard-coded one: the
   * owner can rewrite his templates in the editor, and a rule pointing at a key
   * he deleted must fall back to a real message rather than resolve to an empty
   * body. The UI surfaces the miss so the pointer gets repaired instead of
   * silently drifting.
   */
  function coerceTemplateKey(v, templates) {
    if (v == null || typeof v === 'object') return null;
    const s = String(v).trim();
    if (!s) return null;
    return (templates || []).some(t => t?.key === s) ? s : null;
  }

  /**
   * The live template list — the owner's saved set when present, else the
   * shipped defaults. getTemplates() reads store.templates, which is `$state`,
   * so a rule's preview updates the moment a template is edited.
   */
  export function automationTemplates() {
    const list = getTemplates();
    return Array.isArray(list) && list.length > 0 ? list : [];
  }

  // ── The manifest ─────────────────────────────────────────────────────────
  // Single source of truth for what is dialable. The markup iterates this; it
  // hand-writes no field. Adding a touch = adding an entry here.
  //
  // Field notes:
  //   kind      'hours' | 'days' | 'ratio' | 'hour24' | 'count' | 'fraction'
  //   default   the value in force when nothing is saved
  //   min/max   inclusive, in CANONICAL units
  //   step      input stepper granularity
  //   scale     canonical → display multiplier (fraction 0.5 shows as 50)

  const DIAL_KINDS = {
    hours:    { scale: 1,   step: 1,    unit: 'hours', precision: 0 },
    days:     { scale: 1,   step: 1,    unit: 'days',  precision: 0 },
    ratio:    { scale: 1,   step: 0.05, unit: '×',     precision: 2 },
    hour24:   { scale: 1,   step: 1,    unit: '',      precision: 0 },
    count:    { scale: 1,   step: 5,    unit: 'a day', precision: 0 },
    fraction: { scale: 100, step: 5,    unit: '%',     precision: 0 }
  };

  function coerceKind(kind, raw, min, max) {
    switch (kind) {
      case 'hours':
      case 'days':
      case 'hour24':
      case 'count':    return coerceWhole(raw, min, max);
      case 'ratio':    return coerceRatio(raw, min, max);
      case 'fraction': {
        const n = coerceFraction(raw);
        if (n == null || n < min || n > max) return null;
        return n;
      }
      default: return null;
    }
  }

  /**
   * THE RULES — every automatable touch, one entry each, individually
   * controlled. Order is the order the screen renders.
   *
   * `defaultTemplate` is the key the rule points at out of the box. It is a
   * suggestion, not a lock — every rule's template is switchable.
   */
  export const AUTOMATION_RULES = Object.freeze([
    {
      key: 'reminder',
      label: 'Appointment reminder',
      icon: 'clock',
      base: 'automation.reminder',
      what: 'Goes out before a booked job so nobody is surprised by a van in the driveway.',
      trigger: 'Fires off the job date and time.',
      dial: {
        field: 'leadHours', kind: 'hours', min: 1, max: 168, default: 24,
        label: 'Lead time',
        help: 'How far ahead of the job it goes out. 24 hours lands the evening before a morning job.'
      },
      defaultTemplate: 'tmw',
      // The clause that names WHEN, in the owner's words. `n` is the dial.
      when: (n) => n === 1
        ? '1 hour before a booked job starts'
        : n % 24 === 0 && n >= 24
          ? `${n / 24} ${n === 24 ? 'day' : 'days'} before a booked job starts`
          : `${n} hours before a booked job starts`,
      audience: 'the client on that job'
    },
    {
      key: 'review',
      label: 'Review request',
      icon: 'star',
      base: 'automation.review',
      what: 'Asks for a Google review while the finished work is still the best thing they saw today.',
      trigger: 'Fires when a job is marked done.',
      dial: {
        field: 'delayHours', kind: 'hours', min: 1, max: 336, default: 4,
        label: 'Delay',
        help: 'How long after the job is marked done. Same-day beats next-week by a distance.'
      },
      defaultTemplate: 'review',
      when: (n) => n === 1
        ? '1 hour after a job is marked done'
        : n % 24 === 0 && n >= 24
          ? `${n / 24} ${n === 24 ? 'day' : 'days'} after a job is marked done`
          : `${n} hours after a job is marked done`,
      audience: 'the client on that job'
    },
    {
      key: 'rebook',
      label: 'Rebook nudge',
      icon: 'calendar',
      base: 'automation.rebook',
      what: 'Catches a regular who is drifting, before they drift to somebody else.',
      trigger: "Fires off the client's own booking rhythm, not a fixed calendar.",
      dial: {
        field: 'cadenceMultiplier', kind: 'ratio', min: 0.5, max: 3, default: null,
        // Seeded from the threshold the dashboard already uses to call a
        // regular overdue, so out of the box the nudge fires exactly when the
        // app starts saying "this client is overdue" — one number, one meaning.
        // Overriding here unlinks them.
        defaultFrom: () => overdueCadenceMultiplier(),
        label: 'When to nudge',
        // "Cadence multiple 1.25 ×" was the engineer's control. The same
        // numbers, said the way an owner thinks about a regular.
        choices: [
          { v: 0.9,  l: 'Just before they\'re due' },
          { v: 1,    l: 'The day they\'re due' },
          { v: 1.25, l: 'A little overdue' },
          { v: 1.5,  l: 'Well overdue' },
          { v: 2,    l: 'Twice their usual gap' }
        ],
        help: "Measured from each client's own rhythm, so a monthly client and a twice-a-year client are each nudged at the right time. Starts matched to when Home calls a regular overdue."
      },
      defaultTemplate: 'rebook',
      when: (n, ctx) => {
        const gap = ctx?.exampleGapDays || 60;
        const day = Math.round(gap * n);
        return `When a regular who books every ${gap} days hasn't booked by day ${day}`;
      },
      audience: 'that client'
    },
    {
      key: 'leadFollowUp',
      label: 'Lead follow-up',
      icon: 'leads',
      base: 'automation.leadFollowUp',
      what: "Chases a lead that went quiet and never got booked.",
      trigger: 'Fires off the last contact date on the lead.',
      dial: {
        field: 'afterDays', kind: 'days', min: 1, max: 90, default: null,
        // Seeded from the existing cooling-lead threshold so the two numbers
        // agree out of the box: whatever the dashboard calls "cooling" is what
        // gets chased. Overriding here unlinks them.
        defaultFrom: () => staleLeadDays(),
        label: 'Quiet for',
        help: 'Days of silence before the chase. Defaults to the same window the dashboard uses to flag a lead as cooling.'
      },
      defaultTemplate: 'followup',
      when: (n) => `${n} ${n === 1 ? 'day' : 'days'} after the last contact with a lead that never booked`,
      audience: 'that lead'
    }
  ]);

  /**
   * THE INVOICE CHASE LADDER — its own shape, because a ladder is not a rule.
   *
   * Three rungs, each independently switchable, each with its own delay and its
   * own message. The parent switch arms the ladder as a whole; a rung only
   * counts when both it and the parent are on.
   *
   * Defaults are staged so the tone can escalate: a light nudge, a firmer one,
   * then a final notice — all pointing at the same shipped reminder template
   * until the owner writes separate ones.
   */
  export const CHASE_LADDER = Object.freeze({
    key: 'invoiceChase',
    label: 'Invoice chase ladder',
    icon: 'invoices',
    base: 'automation.invoiceChase',
    what: 'Walks an unpaid invoice up a staircase of increasingly direct reminders.',
    trigger: "Fires off the invoice's due date, and stops the moment it is marked paid.",
    audience: 'the client on that invoice',
    rungs: Object.freeze([
      { field: 'r1', label: 'First nudge',  defaultDays: 2,  defaultTemplate: 'reminder' },
      { field: 'r2', label: 'Second nudge', defaultDays: 7,  defaultTemplate: 'reminder' },
      { field: 'r3', label: 'Final notice', defaultDays: 14, defaultTemplate: 'reminder' }
    ]),
    dial: { kind: 'days', min: 1, max: 180, label: 'After due' }
  });

  /**
   * THE GUARDS — global rails that apply to every rule above, on by default.
   *
   * These are not conveniences. Quiet hours are the difference between a
   * business and a nuisance; the cap is the blast radius if a rule is ever
   * mis-dialled; the opt-out list is the law.
   */
  export const AUTOMATION_GUARDS = Object.freeze([
    {
      key: 'quiet',
      label: 'Quiet hours',
      togglePath: 'automation.guards.quietEnabled',
      toggleDefault: true,
      what: 'Nothing automatic goes out overnight. Anything that comes due inside the quiet window waits for morning — it is held, never dropped.',
      dials: [
        { path: 'automation.guards.quietStartHour', kind: 'hour24', min: 0, max: 23, default: 21, label: 'Quiet from' },
        { path: 'automation.guards.quietEndHour',   kind: 'hour24', min: 0, max: 23, default: 8,  label: 'Until' }
      ]
    },
    {
      key: 'cap',
      label: 'Daily send cap',
      togglePath: 'automation.guards.capEnabled',
      toggleDefault: true,
      what: 'A hard ceiling on automatic texts per day, across every rule combined. If a rule is ever mis-dialled, this is what stops it becoming a hundred texts before anyone notices.',
      dials: [
        { path: 'automation.guards.dailyCap', kind: 'count', min: 1, max: 500, default: 40, label: 'At most' }
      ]
    }
  ]);

  /**
   * The opt-out rail. Deliberately NOT a toggle.
   *
   * Anyone who texts STOP is flagged `smsOptOut` and is already excluded from
   * every campaign send (campaigns.svelte.js audience builder), and Twilio
   * rejects the send anyway with error 21610. A switch here would offer the
   * owner a way to do something unlawful that would not even work. So it
   * renders as a stated, permanent rail.
   */
  export const OPT_OUT_RAIL = Object.freeze({
    label: 'Opt-outs are always honoured',
    what: 'Anyone who has replied STOP is excluded from every automatic message, permanently and without exception. This is not switchable — it is the law, and Twilio blocks the send regardless.'
  });

  /** The two smartParse judgement calls, surfaced as dials. */
  export const INSIGHT_DIALS = Object.freeze([
    {
      path: 'automation.insight.maxAgeDays',
      kind: 'days', min: 1, max: 365, default: INSIGHT_DEFAULTS.maxAgeDays,
      label: 'Ignore asks older than',
      help: 'A "can you come Thursday?" from five weeks ago is history, not a job to do. Past this age the inbox stops flagging it as needing action.'
    },
    {
      path: 'automation.insight.minConfidence',
      kind: 'fraction', min: 0, max: 1, default: INSIGHT_DEFAULTS.minConfidence,
      label: 'Minimum certainty for a date',
      help: 'How sure the app must be that a text names a real date before it offers a one-tap booking. Lower catches more; higher guesses less.'
    }
  ]);

  // ── Resolvers ────────────────────────────────────────────────────────────
  // One read-through accessor per tunable: validated override first, compiled
  // default second. With an empty settings map every one of these returns the
  // shipped value. All of them read `store.settings`, which is `$state`, so a
  // `$derived` calling them re-runs the instant a dial is saved.

  function readToggle(path, fallback) {
    const v = coerceToggle(getPath(settingsDoc(), path));
    return v == null ? fallback : v;
  }

  function readDial(path, kind, min, max, fallback) {
    const v = coerceKind(kind, getPath(settingsDoc(), path), min, max);
    return v == null ? fallback : v;
  }

  function readTemplate(path, fallback, templates) {
    const v = coerceTemplateKey(getPath(settingsDoc(), path), templates);
    if (v != null) return v;
    // The default itself must exist in the live list — an owner who deleted the
    // shipped template a rule points at should land on a real message, not an
    // empty body. First template is the last resort; the list is never empty
    // (getTemplates falls back to DEFAULT_TEMPLATES).
    const list = templates || automationTemplates();
    if (list.some(t => t?.key === fallback)) return fallback;
    return list[0]?.key || null;
  }

  /**
   * The default for a rule's dial — a literal, or seeded from another setting.
   *
   * A seeded value is CLAMPED into this dial's own range before it is returned.
   * The two seeds come from settings with wider bounds than the dials they feed
   * (staleLeadDays allows up to 365, this dial stops at 90; the overdue
   * multiplier allows up to 4×, this dial stops at 3×). Without the clamp an
   * owner who pushed one of those to its limit would open this screen to a
   * number the input itself would refuse to accept back.
   */
  function ruleDialDefault(rule) {
    const raw = rule.dial.defaultFrom ? rule.dial.defaultFrom() : rule.dial.default;
    const inRange = coerceKind(rule.dial.kind, raw, rule.dial.min, rule.dial.max);
    if (inRange != null) return inRange;
    const n = toFiniteNumber(raw);
    if (n == null) return rule.dial.min;
    return Math.min(rule.dial.max, Math.max(rule.dial.min, n));
  }

  /**
   * The resolved state of one rule. This is the shape a scheduler would read.
   * @returns {{key,enabled,dialValue,templateKey,templateMissing}}
   */
  export function automationRule(key) {
    const rule = AUTOMATION_RULES.find(r => r.key === key);
    if (!rule) return null;
    const templates = automationTemplates();
    const rawTpl = getPath(settingsDoc(), `${rule.base}.template`);
    return {
      key: rule.key,
      enabled: readToggle(`${rule.base}.enabled`, false),
      dialValue: readDial(`${rule.base}.${rule.dial.field}`, rule.dial.kind, rule.dial.min, rule.dial.max, ruleDialDefault(rule)),
      templateKey: readTemplate(`${rule.base}.template`, rule.defaultTemplate, templates),
      // True when a key was saved but no longer names a live template — the UI
      // says so rather than letting the pointer rot silently.
      templateMissing: rawTpl != null && coerceTemplateKey(rawTpl, templates) == null
    };
  }

  /** The resolved chase ladder: parent switch plus each rung. */
  export function automationLadder() {
    const templates = automationTemplates();
    const L = CHASE_LADDER;
    return {
      enabled: readToggle(`${L.base}.enabled`, false),
      rungs: L.rungs.map(r => {
        const rawTpl = getPath(settingsDoc(), `${L.base}.${r.field}.template`);
        return {
          field: r.field,
          label: r.label,
          enabled: readToggle(`${L.base}.${r.field}.enabled`, false),
          afterDays: readDial(`${L.base}.${r.field}.afterDays`, L.dial.kind, L.dial.min, L.dial.max, r.defaultDays),
          templateKey: readTemplate(`${L.base}.${r.field}.template`, r.defaultTemplate, templates),
          templateMissing: rawTpl != null && coerceTemplateKey(rawTpl, templates) == null
        };
      })
    };
  }

  /** The resolved global guards. This is the shape a scheduler would enforce. */
  export function automationGuards() {
    const g = {};
    for (const guard of AUTOMATION_GUARDS) {
      g[guard.key] = { enabled: readToggle(guard.togglePath, guard.toggleDefault) };
      for (const d of guard.dials) {
        g[guard.key][d.path.split('.').pop()] = readDial(d.path, d.kind, d.min, d.max, d.default);
      }
    }
    // Never a setting. Stated here so a consumer reading this object cannot
    // miss it, and cannot switch it off by writing a Firestore field.
    g.honourOptOut = true;
    return g;
  }

  /**
   * The smartParse tuning, ready to hand straight to threadInsight().
   *
   *   import { threadInsight } from './comms/smartParse.js';
   *   import { insightTuning } from './AutomationSettings.svelte';
   *   const insight = $derived(threadInsight(thread, insightTuning()));
   *
   * NOT YET WIRED. The five surfaces that read conversations — ThreadList,
   * ThreadIntel, CampaignDrill, routes/Comms, routes/Dashboard — still call
   * threadInsight(thread) with no tuning, so they run on INSIGHT_DEFAULTS.
   * Those files are outside this change's ownership; wiring each is the
   * one-line edit above. The UI states this plainly rather than presenting a
   * dial that quietly does nothing.
   */
  export function insightTuning() {
    return {
      maxAgeDays: readDial('automation.insight.maxAgeDays', 'days', 1, 365, INSIGHT_DEFAULTS.maxAgeDays),
      minConfidence: readDial('automation.insight.minConfidence', 'fraction', 0, 1, INSIGHT_DEFAULTS.minConfidence)
    };
  }

  /**
   * Roll-up for a header chip or a dashboard line.
   * `armed` is hard-coded 0 and must stay that way until a scheduled function
   * actually exists. It is not derived from the switches on purpose: the number
   * of rules that CAN send today is zero regardless of what is switched on.
   */
  export function automationSummary() {
    let configured = 0;
    for (const r of AUTOMATION_RULES) if (automationRule(r.key).enabled) configured++;
    const ladder = automationLadder();
    if (ladder.enabled && ladder.rungs.some(r => r.enabled)) configured++;
    return {
      total: AUTOMATION_RULES.length + 1,
      configured,
      armed: 0,
      schedulerDeployed: false
    };
  }

  /** The automation change log, newest first. */
  export function automationLog() {
    const log = getPath(settingsDoc(), 'automation.log');
    return Array.isArray(log) ? log : [];
  }

  // ── Writes ───────────────────────────────────────────────────────────────

  /**
   * Only the owner changes settings. Firestore rules on this project are
   * permissive, so this client-side gate is the real one. isAdminView() is
   * deliberately false while an admin is "viewing as" a crew member.
   */
  function requireOwner() {
    if (!isAdminView()) throw new Error('Only the owner can change automation settings.');
  }

  /**
   * Write one automation value and log it.
   *
   * `value === null` clears the override, restoring the compiled default. An
   * explicit null, not an omitted key: Firestore writes here are
   * set(…, { merge: true }), which preserves keys left OUT of the patch, so
   * "reset by omission" would silently do nothing. Every resolver above reads
   * null as "no override" through its coercer.
   *
   * The patch rebuilds the WHOLE settings map from fresh server state inside
   * patchData's transaction, so a concurrent edit to a pay rate cannot be
   * erased by a toggle here.
   */
  export async function saveAutomation(path, value, label) {
    requireOwner();
    if (!path || splitPath(path).some(p => FORBIDDEN_KEYS.has(p))) {
      throw new Error(`Bad automation path: ${path}`);
    }
    const before = getPath(settingsDoc(), path) ?? null;
    const at = new Date().toISOString();
    const by = viewerName() || 'unknown';
    await patchData((raw) => {
      const current = plainObject(raw?.settings);
      const next = setPath(current, path, value);
      const entry = { at, by, path, label: label || path, from: before, to: value };
      const prior = Array.isArray(next.automation?.log) ? next.automation.log : [];
      next.automation = { ...plainObject(next.automation), log: [entry, ...prior].slice(0, AUTOMATION_LOG_MAX) };
      // setPath already wrote the value into next.automation; the spread above
      // preserves it. Re-apply defensively so the order of these two lines can
      // never become load-bearing.
      const reapplied = setPath(next, path, value);
      reapplied.updatedAt = at;
      reapplied.updatedBy = by;
      return { settings: reapplied };
    });
    return value;
  }

  // ── Formatting ───────────────────────────────────────────────────────────

  /** The listed choice nearest a stored multiple (a value set before the
   *  choices existed still shows as the closest words). */
  function nearestChoice(choices, n) {
    const x = Number(n);
    if (!Number.isFinite(x) || !choices?.length) return choices?.[0]?.v;
    return choices.reduce((best, c) => (Math.abs(c.v - x) < Math.abs(best.v - x) ? c : best), choices[0]).v;
  }

  function fmtRatio(n) {
    return String(Number(Number(n).toFixed(2)));
  }

  /** 0 → '12am', 8 → '8am', 13 → '1pm', 21 → '9pm'. */
  export function fmtHour(h) {
    const n = Number(h);
    if (!Number.isFinite(n)) return '—';
    const hh = ((Math.round(n) % 24) + 24) % 24;
    const ampm = hh >= 12 ? 'pm' : 'am';
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${h12}${ampm}`;
  }

  /** Canonical → what the input box shows (fraction 0.5 → 50). */
  export function dialToInput(kind, value) {
    if (value == null) return '';
    const k = DIAL_KINDS[kind];
    if (!k) return String(value);
    const scaled = Number(value) * k.scale;
    if (!Number.isFinite(scaled)) return '';
    return Number(scaled.toFixed(k.precision));
  }

  /**
   * What the input box holds → canonical (50 → 0.5).
   * Returns null for an empty or non-numeric box — NOT 0. An owner who selects
   * the number and hits delete is mid-edit, not setting the cap to zero.
   */
  export function dialFromInput(kind, input) {
    const k = DIAL_KINDS[kind];
    const n = toFiniteNumber(input);
    if (n == null || !k) return null;
    if (k.scale === 1) return n;
    return Math.round((n / k.scale) * 1e4) / 1e4;
  }

  export function dialMeta(kind) {
    return DIAL_KINDS[kind] || DIAL_KINDS.days;
  }

  /** Plain-English "what would have been acceptable", in the owner's words. */
  export function dialRangeMessage(label, kind, min, max) {
    const k = dialMeta(kind);
    const lo = Number((min * k.scale).toFixed(k.precision));
    const hi = Number((max * k.scale).toFixed(k.precision));
    if (kind === 'hour24') return `${label} must be an hour of the day, 0 to 23.`;
    if (kind === 'ratio')  return `${label} must be a multiple between ${lo}× and ${hi}×.`;
    if (kind === 'fraction') return `${label} must be between ${lo}% and ${hi}%.`;
    return `${label} must be a whole number between ${lo} and ${hi}.`;
  }
</script>

<script>
  import { renderTemplate } from './comms.svelte.js';
  import { avgGapDays, isJobDone } from './pay.js';
  import { money } from './format.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';
  import { serviceNoun, jobNoun } from './trades.js';

  // headless: the host already titles this section (Settings' panel header
  // says "Automation / Automatic messages"), so the component's own eyebrow and
  // title would print the same two lines a second time, directly underneath.
  let { compact = false, headless = false } = $props();

  const canEdit = $derived(isAdminView());
  const templates = $derived(automationTemplates());
  const summary = $derived(automationSummary());
  const ladder = $derived(automationLadder());
  const guards = $derived(automationGuards());
  const tuning = $derived(insightTuning());
  const log = $derived(automationLog());

  // In-flight writes, keyed by path. A map rather than a single flag so a slow
  // Firestore round-trip on one dial does not grey out — or silently swallow a
  // click on — every other control on the screen. patchData is transactional,
  // so two concurrent writes to different paths cannot eat each other.
  let busy = $state({});

  // ── Preview context ──────────────────────────────────────────────────────
  // Previews render through the REAL renderTemplate with plausible values, so
  // what is shown on screen is character-for-character what would be sent.
  // A real client's first name when there is one — a preview that says "Hi
  // Jane" when every customer is called something else teaches nothing.
  const sampleName = $derived.by(() => {
    const first = (store.clients || []).find(c => (c?.name || '').trim());
    const raw = (first?.name || '').trim();
    return raw ? raw.split(/\s+/)[0] : 'Jane';
  });

  // The preview reads like a real text: a date a week out (not a fixed
  // "Thursday, August 6" that went stale) and the app's one time style, "9am".
  const previewDate = (() => {
    const d = new Date(); d.setDate(d.getDate() + 7);
    return d.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  })();
  const previewCtx = $derived({
    name: sampleName,
    date: previewDate,
    time: '9am',
    service: serviceNoun(),
    total: money(180)
  });

  // A real cadence from real data, so the rebook preview is grounded in this
  // business and not a made-up 60 days. Median across clients with enough
  // history to have a rhythm at all; falls back to 60 when there isn't one.
  const exampleGapDays = $derived.by(() => {
    const byClient = new Map();
    for (const j of (store.jobs || [])) {
      if (j?.clientId == null || !j?.date || !isJobDone(j)) continue;
      const list = byClient.get(j.clientId) || [];
      list.push(j.date);
      byClient.set(j.clientId, list);
    }
    const gaps = [];
    for (const dates of byClient.values()) {
      if (dates.length < 3) continue;
      const g = avgGapDays(dates);
      if (Number.isFinite(g) && g > 0) gaps.push(g);
    }
    if (!gaps.length) return 60;
    gaps.sort((a, b) => a - b);
    return Math.round(gaps[Math.floor(gaps.length / 2)]);
  });

  function bodyFor(key) {
    const t = templates.find(x => x?.key === key);
    if (!t) return '';
    return renderTemplate(t.body, previewCtx);
  }

  function labelFor(key) {
    return templates.find(x => x?.key === key)?.label || key || '—';
  }

  // ── Write helpers ────────────────────────────────────────────────────────
  async function commit(path, value, label) {
    if (busy[path]) return;
    busy = { ...busy, [path]: true };
    try {
      await saveAutomation(path, value, label);
    } catch (e) {
      toast.error(e?.message || 'Could not save');
    } finally {
      const next = { ...busy };
      delete next[path];
      busy = next;
    }
  }

  function toggle(path, current, label) {
    commit(path, !current, label);
  }

  /**
   * Commit a dial from its input. Invalid input is refused and the box is put
   * back to the value actually in force — an out-of-range number must never
   * appear to have been accepted.
   */
  function commitDial(el, spec, label) {
    const raw = dialFromInput(spec.kind, el.value);
    const coerced = raw == null ? null : coerceKind(spec.kind, raw, spec.min, spec.max);
    if (coerced == null) {
      toast.error(dialRangeMessage(label, spec.kind, spec.min, spec.max));
      el.value = dialToInput(spec.kind, spec.current);
      return;
    }
    if (coerced === spec.current) {
      // Same number, different spelling ("24.0", "1.250"). Nothing to save, but
      // normalise the box so it stops showing a form the app doesn't use.
      el.value = dialToInput(spec.kind, spec.current);
      return;
    }
    commit(spec.path, coerced, label);
  }

  function resetDial(spec, label) {
    commit(spec.path, null, `${label} — back to default`);
  }

  // ── Rule rows, resolved for render ───────────────────────────────────────
  const ruleRows = $derived(AUTOMATION_RULES.map(rule => {
    const state = automationRule(rule.key);
    const dialSpec = {
      path: `${rule.base}.${rule.dial.field}`,
      kind: rule.dial.kind,
      min: rule.dial.min,
      max: rule.dial.max,
      current: state.dialValue
    };
    return {
      rule,
      state,
      dialSpec,
      isDefault: getPath(settingsDoc(), dialSpec.path) == null,
      when: rule.when(state.dialValue, { exampleGapDays }),
      body: bodyFor(state.templateKey)
    };
  }));

  // Ladder rungs must climb. A second nudge dialled to fire before the first is
  // not a ladder, it is two messages in the wrong order — say so at the rung
  // that broke it rather than letting it ship silently.
  const ladderRows = $derived(ladder.rungs.map((rung, i) => {
    const prior = ladder.rungs.slice(0, i).filter(r => r.enabled);
    const priorSame = prior.find(r => r.templateKey === rung.templateKey);
    const outOfOrder = rung.enabled && prior.some(r => r.afterDays >= rung.afterDays);
    return {
      rung,
      dialSpec: {
        path: `${CHASE_LADDER.base}.${rung.field}.afterDays`,
        kind: CHASE_LADDER.dial.kind,
        min: CHASE_LADDER.dial.min,
        max: CHASE_LADDER.dial.max,
        current: rung.afterDays
      },
      isDefault: getPath(settingsDoc(), `${CHASE_LADDER.base}.${rung.field}.afterDays`) == null,
      outOfOrder,
      sameAs: priorSame ? priorSame.label : null,
      body: bodyFor(rung.templateKey)
    };
  }));

  const quietLabel = $derived.by(() => {
    const g = guards.quiet;
    if (!g?.enabled) return 'Off — automatic messages could go out at any hour.';
    if (g.quietStartHour === g.quietEndHour) {
      return `Quiet all day from ${fmtHour(g.quietStartHour)} — nothing would ever send.`;
    }
    return `Nothing sends between ${fmtHour(g.quietStartHour)} and ${fmtHour(g.quietEndHour)}. `
         + `Anything due in that window waits until ${fmtHour(g.quietEndHour)}.`;
  });

  const capLabel = $derived.by(() => {
    const g = guards.cap;
    if (!g?.enabled) return 'Off — no ceiling on how many automatic texts could go out in a day.';
    return `At most ${g.dailyCap} automatic ${g.dailyCap === 1 ? 'text' : 'texts'} a day across every rule combined. `
         + 'Anything over waits for tomorrow.';
  });

  const insightRows = $derived(INSIGHT_DIALS.map(d => ({
    dial: d,
    current: d.kind === 'fraction' ? tuning.minConfidence : tuning.maxAgeDays,
    isDefault: getPath(settingsDoc(), d.path) == null
  })));

  function fmtLogValue(v) {
    if (v === null || v === undefined) return 'default';
    if (v === true) return 'on';
    if (v === false) return 'off';
    return String(v);
  }

  function fmtLogTime(at) {
    try { return new Date(at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
    catch { return ''; }
  }
</script>

<section class="auto" class:compact aria-labelledby={headless ? null : 'auto-h'} aria-label={headless ? 'Automatic messages' : null}>
  <header class="auto-head">
    {#if !headless}
      <p class="eyebrow">Automation</p>
      <h2 class="auto-title" id="auto-h">Automatic messages</h2>
    {/if}
    <p class="auto-sub">
      Every message the app could send on its own, and when.
    </p>
  </header>

  <!-- ─────────────────────────────────────────────────────────────────────
       THE STATE OF PLAY. This is the first thing read and it tells the truth
       before any switch is touched. It stays visible with rules switched on —
       switching a rule on records an intent, it does not create a send.
       ───────────────────────────────────────────────────────────────────── -->
  <div class="armed" role="note">
    <div class="armed-body">
      <p class="armed-title">Nothing sends on its own yet.</p>
      <p class="armed-text">
        Automatic sending isn't switched on in CrewDocket yet, so every text still goes out
        because someone pressed send — whatever is switched on below.
      </p>
      <p class="armed-text">
        Set each message up the way you'd want it now. When automatic sending arrives it
        starts from exactly <em>this</em>, and only for the ones you've switched on.
      </p>
      <p class="armed-meter">
        <span class="num">{summary.configured}</span> of {summary.total} set ·
        <span class="num">{summary.armed}</span> can send
      </p>
    </div>
  </div>

  {#if !canEdit}
    <p class="locked">Viewing only. Automation settings can be changed by the owner.</p>
  {/if}

  <!-- ── The touches ────────────────────────────────────────────────────── -->
  <div class="group">
    <div class="group-head">
      <h3 class="group-title">Each automatic touch</h3>
      <p class="group-sub">One switch, one dial and one message per rule. All off out of the box.</p>
    </div>

    {#each ruleRows as row (row.rule.key)}
      <article class="rule" class:on={row.state.enabled}>
        <div class="rule-top">
          <button
            type="button"
            role="switch"
            class="sw"
            aria-checked={row.state.enabled}
            aria-label="{row.rule.label} — {row.state.enabled ? 'set' : 'off'}"
            disabled={!canEdit || busy[`${row.rule.base}.enabled`]}
            onclick={() => toggle(`${row.rule.base}.enabled`, row.state.enabled, row.rule.label)}
          ><span class="sw-knob"></span></button>

          <div class="rule-id">
            <h4 class="rule-name">
              <Icon name={row.rule.icon} size={13} />
              {row.rule.label}
            </h4>
            <p class="rule-what">{row.rule.what}</p>
          </div>

          <span class="state" data-state={row.state.enabled ? 'set' : 'off'}>
            <span class="dot" aria-hidden="true"></span>
            {row.state.enabled ? 'Set · dormant' : 'Off'}
          </span>
        </div>

        <div class="controls">
          {#if row.rule.dial.choices}
            <label class="ctl">
              <span class="ctl-label">{row.rule.dial.label}</span>
              <select
                class="pick"
                value={String(nearestChoice(row.rule.dial.choices, row.state.dialValue))}
                disabled={!canEdit || busy[row.dialSpec.path]}
                onchange={(e) => { const v = Number(e.currentTarget.value); if (v !== row.dialSpec.current) commit(row.dialSpec.path, v, row.rule.dial.label); }}
              >
                {#each row.rule.dial.choices as c (c.v)}
                  <option value={String(c.v)}>{c.l}</option>
                {/each}
              </select>
            </label>
          {:else}
          <label class="ctl">
            <span class="ctl-label">{row.rule.dial.label}</span>
            <span class="dial-wrap">
              <input
                class="dial num"
                type="number"
                inputmode="numeric"
                step={dialMeta(row.dialSpec.kind).step}
                min={dialToInput(row.dialSpec.kind, row.dialSpec.min)}
                max={dialToInput(row.dialSpec.kind, row.dialSpec.max)}
                value={dialToInput(row.dialSpec.kind, row.state.dialValue)}
                disabled={!canEdit || busy[row.dialSpec.path]}
                onchange={(e) => commitDial(e.currentTarget, row.dialSpec, row.rule.dial.label)}
              />
              <span class="unit">{dialMeta(row.dialSpec.kind).unit}</span>
            </span>
          </label>
          {/if}

          <label class="ctl">
            <span class="ctl-label">Message</span>
            <select
              class="pick"
              value={row.state.templateKey}
              disabled={!canEdit || busy[`${row.rule.base}.template`]}
              onchange={(e) => commit(`${row.rule.base}.template`, e.currentTarget.value, `${row.rule.label} message`)}
            >
              {#each templates as t (t.key)}
                <option value={t.key}>{t.label}</option>
              {/each}
            </select>
          </label>

          {#if !row.isDefault}
            <button
              type="button"
              class="reset"
              disabled={!canEdit || busy[row.dialSpec.path]}
              onclick={() => resetDial(row.dialSpec, row.rule.dial.label)}
            >Reset timing</button>
          {/if}
        </div>

        <p class="ctl-help">{row.rule.dial.help}</p>

        {#if row.state.templateMissing}
          <p class="warn">
            <span class="dot warn-dot" aria-hidden="true"></span>
            This rule pointed at a message that no longer exists. It is using
            <strong>{labelFor(row.state.templateKey)}</strong> instead — pick the one you want.
          </p>
        {/if}

        <!-- The preview. Rendered through the real template engine, so this is
             character-for-character what would go out. -->
        <div class="preview">
          <p class="preview-when">{row.when}, text {row.rule.audience}:</p>
          <blockquote class="preview-body">{row.body}</blockquote>
          <p class="preview-foot">{row.rule.trigger}</p>
        </div>
        <!-- The {review} it would send as-is. Left visible on purpose (a gap
             the owner sees before a customer does) — and here, the fix. -->
        {#if row.body.includes('{review}')}
          <p class="warn">
            <span class="dot warn-dot" aria-hidden="true"></span>
            <span>This text needs your Google review link — <a class="warn-link" href="#/settings?s=set-business">add it in Business details</a>.</span>
          </p>
        {/if}
      </article>
    {/each}

    <!-- ── The chase ladder ───────────────────────────────────────────────── -->
    <article class="rule ladder" class:on={ladder.enabled}>
      <div class="rule-top">
        <button
          type="button"
          role="switch"
          class="sw"
          aria-checked={ladder.enabled}
          aria-label="{CHASE_LADDER.label} — {ladder.enabled ? 'set' : 'off'}"
          disabled={!canEdit || busy[`${CHASE_LADDER.base}.enabled`]}
          onclick={() => toggle(`${CHASE_LADDER.base}.enabled`, ladder.enabled, CHASE_LADDER.label)}
        ><span class="sw-knob"></span></button>

        <div class="rule-id">
          <h4 class="rule-name">
            <Icon name={CHASE_LADDER.icon} size={13} />
            {CHASE_LADDER.label}
          </h4>
          <p class="rule-what">{CHASE_LADDER.what}</p>
        </div>

        <span class="state" data-state={ladder.enabled ? 'set' : 'off'}>
          <span class="dot" aria-hidden="true"></span>
          {ladder.enabled ? 'Set · dormant' : 'Off'}
        </span>
      </div>

      <p class="ctl-help">
        Each rung is its own message on its own delay, so the tone can climb. A rung only
        counts when both it and the ladder above are switched on.
      </p>

      <ol class="rungs">
        {#each ladderRows as r (r.rung.field)}
          <li class="rung" class:muted={!ladder.enabled}>
            <div class="rung-top">
              <button
                type="button"
                role="switch"
                class="sw sw-sm"
                aria-checked={r.rung.enabled}
                aria-label="{r.rung.label} — {r.rung.enabled ? 'set' : 'off'}"
                disabled={!canEdit || busy[`${CHASE_LADDER.base}.${r.rung.field}.enabled`]}
                onclick={() => toggle(`${CHASE_LADDER.base}.${r.rung.field}.enabled`, r.rung.enabled, r.rung.label)}
              ><span class="sw-knob"></span></button>

              <span class="rung-name">{r.rung.label}</span>

              <span class="dial-wrap tight">
                <input
                  class="dial num"
                  type="number"
                  inputmode="numeric"
                  step="1"
                  min={CHASE_LADDER.dial.min}
                  max={CHASE_LADDER.dial.max}
                  aria-label="{r.rung.label}: days after the due date"
                  value={r.rung.afterDays}
                  disabled={!canEdit || busy[r.dialSpec.path]}
                  onchange={(e) => commitDial(e.currentTarget, r.dialSpec, `${r.rung.label} delay`)}
                />
                <span class="unit">days after due</span>
              </span>

              <select
                class="pick"
                aria-label="{r.rung.label}: message to send"
                value={r.rung.templateKey}
                disabled={!canEdit || busy[`${CHASE_LADDER.base}.${r.rung.field}.template`]}
                onchange={(e) => commit(`${CHASE_LADDER.base}.${r.rung.field}.template`, e.currentTarget.value, `${r.rung.label} message`)}
              >
                {#each templates as t (t.key)}
                  <option value={t.key}>{t.label}</option>
                {/each}
              </select>

              {#if !r.isDefault}
                <button
                  type="button"
                  class="reset"
                  disabled={!canEdit || busy[r.dialSpec.path]}
                  onclick={() => resetDial(r.dialSpec, `${r.rung.label} delay`)}
                >Reset</button>
              {/if}
            </div>

            {#if r.outOfOrder}
              <p class="warn">
                <span class="dot warn-dot" aria-hidden="true"></span>
                This rung fires no later than one above it, so the ladder would go out of order.
                Give it a longer delay.
              </p>
            {/if}

            {#if r.rung.templateMissing}
              <p class="warn">
                <span class="dot warn-dot" aria-hidden="true"></span>
                Pointed at a message that no longer exists — using
                <strong>{labelFor(r.rung.templateKey)}</strong> instead.
              </p>
            {/if}

            <div class="preview">
              <p class="preview-when">
                {r.rung.afterDays} {r.rung.afterDays === 1 ? 'day' : 'days'} after an invoice is due
                and still unpaid, text {CHASE_LADDER.audience}:
              </p>
              {#if r.sameAs}
                <p class="preview-same">Same message as the {r.sameAs.toLowerCase()}.</p>
              {/if}
              <blockquote class="preview-body">{r.body}</blockquote>
            </div>
          </li>
        {/each}
      </ol>

      <p class="preview-foot ladder-foot">{CHASE_LADDER.trigger}</p>
    </article>
  </div>

  <!-- ── Guards ─────────────────────────────────────────────────────────── -->
  <div class="group">
    <div class="group-head">
      <h3 class="group-title">Guards</h3>
      <p class="group-sub">
        Rails that apply to every rule above, together. On by default, and the right
        answer is almost always to leave them on.
      </p>
    </div>

    {#each AUTOMATION_GUARDS as guard (guard.key)}
      {@const on = guards[guard.key].enabled}
      <article class="guard" class:on>
        <div class="rule-top">
          <button
            type="button"
            role="switch"
            class="sw"
            aria-checked={on}
            aria-label="{guard.label} — {on ? 'on' : 'off'}"
            disabled={!canEdit || busy[guard.togglePath]}
            onclick={() => toggle(guard.togglePath, on, guard.label)}
          ><span class="sw-knob"></span></button>

          <div class="rule-id">
            <h4 class="rule-name">{guard.label}</h4>
            <p class="rule-what">{guard.what}</p>
          </div>

          <span class="state" data-state={on ? 'guard' : 'risk'}>
            <span class="dot" aria-hidden="true"></span>
            {on ? 'On' : 'Off'}
          </span>
        </div>

        <div class="controls">
          {#each guard.dials as d (d.path)}
            {@const key = d.path.split('.').pop()}
            {@const current = guards[guard.key][key]}
            <label class="ctl">
              <span class="ctl-label">{d.label}</span>
              <span class="dial-wrap">
                <input
                  class="dial num"
                  type="number"
                  inputmode="numeric"
                  step={dialMeta(d.kind).step}
                  min={dialToInput(d.kind, d.min)}
                  max={dialToInput(d.kind, d.max)}
                  value={dialToInput(d.kind, current)}
                  disabled={!canEdit || !on || busy[d.path]}
                  onchange={(e) => commitDial(e.currentTarget, { path: d.path, kind: d.kind, min: d.min, max: d.max, current }, d.label)}
                />
                <span class="unit">
                  {#if d.kind === 'hour24'}{fmtHour(current)}{:else}{dialMeta(d.kind).unit}{/if}
                </span>
              </span>
            </label>
          {/each}
        </div>

        <p class="guard-read">{guard.key === 'quiet' ? quietLabel : capLabel}</p>
      </article>
    {/each}

    <!-- The rail that is not a switch. -->
    <article class="guard fixed">
      <div class="rule-top">
        <span class="lockmark" aria-hidden="true"><Icon name="check" size={13} /></span>
        <div class="rule-id">
          <h4 class="rule-name">{OPT_OUT_RAIL.label}</h4>
          <p class="rule-what">{OPT_OUT_RAIL.what}</p>
        </div>
        <span class="state" data-state="guard">
          <span class="dot" aria-hidden="true"></span>
          Always on
        </span>
      </div>
    </article>
  </div>

  <!-- ── Conversation reading ───────────────────────────────────────────── -->
  <div class="group">
    <div class="group-head">
      <h3 class="group-title">How the app reads conversations</h3>
      <p class="group-sub">
        The two judgement calls behind the booking chips in the inbox. These change what
        gets flagged as needing action — they never change what a text is understood to say.
      </p>
    </div>

    <p class="note">
      <span class="dot note-dot" aria-hidden="true"></span>
      <span>
        Not connected yet. The inbox, the dashboard and the campaign roster still read
        conversations with the values shipped in the app. These dials record what you want;
        pointing those screens at them is a one-line change per screen.
      </span>
    </p>

    {#each insightRows as row (row.dial.path)}
      <div class="tune">
        <div class="tune-id">
          <span class="ctl-label">{row.dial.label}</span>
          <p class="rule-what">{row.dial.help}</p>
        </div>
        <span class="dial-wrap">
          <input
            class="dial num"
            type="number"
            inputmode="numeric"
            step={dialMeta(row.dial.kind).step}
            min={dialToInput(row.dial.kind, row.dial.min)}
            max={dialToInput(row.dial.kind, row.dial.max)}
            aria-label={row.dial.label}
            value={dialToInput(row.dial.kind, row.current)}
            disabled={!canEdit || busy[row.dial.path]}
            onchange={(e) => commitDial(e.currentTarget, { path: row.dial.path, kind: row.dial.kind, min: row.dial.min, max: row.dial.max, current: row.current }, row.dial.label)}
          />
          <span class="unit">{dialMeta(row.dial.kind).unit}</span>
        </span>
        {#if !row.isDefault}
          <button
            type="button"
            class="reset"
            disabled={!canEdit || busy[row.dial.path]}
            onclick={() => resetDial({ path: row.dial.path }, row.dial.label)}
          >Reset</button>
        {:else}
          <span class="default-tag">Default</span>
        {/if}
      </div>
    {/each}
  </div>

  <!-- ── Change log ─────────────────────────────────────────────────────── -->
  {#if log.length > 0}
    <div class="group">
      <div class="group-head">
        <h3 class="group-title">Recent changes</h3>
        <p class="group-sub">The last {AUTOMATION_LOG_MAX} automation changes. Kept apart from the money audit trail.</p>
      </div>
      <ul class="log">
        {#each log.slice(0, 8) as e, i (e.at + '|' + e.path + '|' + i)}
          <li class="log-row">
            <span class="log-what">{e.label}</span>
            <span class="log-move num">{fmtLogValue(e.from)} → {fmtLogValue(e.to)}</span>
            <span class="log-meta">{e.by} · {fmtLogTime(e.at)}</span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  <footer class="auto-foot">
    <p>
      Nothing on this screen touches money. Crew pay and issued invoices are frozen by the
      snapshot written onto each job and invoice when it was completed — changing anything
      here cannot move a past payout or a past amount owing.
    </p>
    <p>
      To actually arm any of this, a scheduled function has to be built and deployed. That
      is a deliberate decision, separate from this screen, and it is yours to make.
    </p>
  </footer>
</section>

<style>
  /* CARBON. True-neutral surfaces, white-alpha hairlines, one cobalt accent.
     Open hairline-ruled sections — a card only where the thing on screen is a
     real object (a rule, a guard). No gradients, no glows, no uppercase. */

  .auto {
    display: flex;
    flex-direction: column;
    gap: var(--s-7);
    min-width: 0;
  }
  .auto.compact { gap: var(--s-6); }

  /* ── Head ── */
  .auto-head { display: flex; flex-direction: column; gap: 6px; }
  .auto-title {
    font-size: var(--t-lg);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    margin: 0;
  }
  .auto-sub {
    font-size: var(--t-sm);
    color: var(--ink-3);
    max-width: 62ch;
    margin: 0;
    line-height: 1.5;
  }

  /* ── The armed-state statement. The one cobalt rail on the screen. ── */
  /* The state of play, as a plain block between hairlines. It was a card
     with a 2px cobalt rail down its left edge — a rail, and a box inside the
     settings panel. The sentence is the weight here. */
  .armed {
    display: flex;
    gap: var(--s-4);
    padding: var(--s-4) 0;
    background: transparent;
    border: none;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    border-radius: 0;
  }
  .armed-body { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .armed-title {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    margin: 0;
  }
  .armed-text {
    font-size: var(--t-sm);
    color: var(--ink-2);
    line-height: 1.55;
    max-width: 68ch;
    margin: 0;
  }
  .armed-text em { color: var(--ink-1); font-style: italic; }
  .armed-meter {
    font-size: var(--t-xs);
    color: var(--ink-3);
    margin: 2px 0 0;
  }
  .armed-meter .num { color: var(--ink-1); font-weight: 600; }

  .locked {
    font-size: var(--t-sm);
    color: var(--ink-3);
    margin: 0;
  }

  /* ── Groups: open sections, hairline-ruled ── */
  .group { display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; }
  .group-head {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .group-title {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: 0.01em;
    margin: 0;
  }
  .group-sub {
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.5;
    max-width: 66ch;
    margin: 0;
  }

  /* ── A rule is a true object, so it gets a card ── */
  .rule, .guard {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    padding: var(--s-4);
    background: var(--panel-fill);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-xl);
  }
  .rule.on, .guard.on { border-color: var(--line-2); }
  .guard.fixed { background: transparent; }

  .rule-top {
    display: flex;
    align-items: flex-start;
    gap: var(--s-3);
    min-width: 0;
  }
  .rule-id { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .rule-name {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    margin: 0;
    /* A long label wraps rather than truncates — it is the name of the thing,
       and the state pill beside it is flex-shrink:0, so nothing gets pushed
       off. Truncation rails are reserved below for values, not identities. */
    min-width: 0;
  }
  .rule-name :global(svg) { color: var(--cwc-cobalt); flex-shrink: 0; }
  .rule-what {
    font-size: var(--t-sm);
    color: var(--ink-3);
    line-height: 1.5;
    max-width: 62ch;
    margin: 0;
  }

  /* ── State pill. There is no green state on this screen, by design. ── */
  .state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    white-space: nowrap;
    padding-top: 2px;
  }
  .dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--ink-4);
    flex-shrink: 0;
  }
  .state[data-state="set"]   { color: var(--ink-2); }
  .state[data-state="set"] .dot   { background: var(--amber); }
  .state[data-state="guard"] { color: var(--ink-2); }
  .state[data-state="guard"] .dot { background: var(--green); }
  .state[data-state="risk"] .dot  { background: var(--red); }

  .lockmark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 38px; height: 22px;
    flex-shrink: 0;
    border-radius: var(--r-pill);
    border: 1px solid var(--line-2);
    color: var(--green);
  }

  /* ── Switch ── */
  .sw {
    position: relative;
    width: 38px; height: 22px;
    flex-shrink: 0;
    padding: 0;
    border-radius: var(--r-pill);
    border: 1px solid var(--line-2);
    background: var(--bg-3);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .sw-knob {
    position: absolute;
    top: 3px; left: 3px;
    width: 14px; height: 14px;
    border-radius: 50%;
    background: var(--ink-3);
    transition: transform var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .sw[aria-checked="true"] {
    background: var(--accent-solid);
    border-color: var(--accent-solid);
  }
  .sw[aria-checked="true"] .sw-knob { transform: translateX(16px); background: #fff; }
  .sw:disabled { opacity: 0.45; cursor: not-allowed; }
  .sw:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .sw-sm { width: 34px; height: 20px; }
  .sw-sm .sw-knob { width: 12px; height: 12px; top: 3px; left: 3px; }
  .sw-sm[aria-checked="true"] .sw-knob { transform: translateX(14px); }

  /* ── Controls ── */
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--s-3) var(--s-4);
  }
  .ctl { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .ctl-label {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
  }
  .ctl-help {
    font-size: var(--t-xs);
    color: var(--ink-4);
    line-height: 1.5;
    max-width: 66ch;
    margin: 0;
  }

  .dial-wrap {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .dial {
    width: 78px;
    height: 34px;
    padding: 0 10px;
    font-size: var(--t-sm);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--ink-0);
    background: var(--bg-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
  }
  .dial:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; border-color: transparent; }
  .dial:disabled { opacity: 0.45; cursor: not-allowed; }
  .unit {
    font-size: var(--t-xs);
    color: var(--ink-3);
    white-space: nowrap;
  }

  .pick {
    height: 34px;
    max-width: 190px;
    padding: 0 10px;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-1);
    background: var(--bg-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    /* Truncation rail on a long custom template name. */
    text-overflow: ellipsis;
  }
  .pick:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .pick:disabled { opacity: 0.45; cursor: not-allowed; }

  .reset, .default-tag {
    height: 34px;
    padding: 0 12px;
    display: inline-flex;
    align-items: center;
    font-size: var(--t-xs);
    font-weight: 600;
    border-radius: var(--r-md);
    white-space: nowrap;
  }
  .reset {
    color: var(--cwc-cobalt);
    background: transparent;
    border: 1px solid var(--line-2);
    cursor: pointer;
  }
  .reset:hover:not(:disabled) { border-color: var(--line-3); }
  .reset:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .reset:disabled { opacity: 0.45; cursor: not-allowed; }
  .default-tag { color: var(--ink-4); border: 1px solid transparent; }

  /* ── Preview — the point of the screen ── */
  .preview {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: var(--s-3);
    border-left: 1px solid var(--cwc-cobalt);
    background: var(--panel-2-fill);
    border-radius: 0 var(--r-md) var(--r-md) 0;
    min-width: 0;
  }
  .preview-when {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    line-height: 1.5;
    margin: 0;
  }
  .preview-same { font-size: var(--t-xs); color: var(--ink-4); margin: 0; }
  .preview-body {
    font-size: var(--t-sm);
    color: var(--ink-1);
    line-height: 1.55;
    margin: 0;
    /* The message is the deliverable — it wraps, it never truncates. */
    overflow-wrap: anywhere;
  }
  .preview-foot {
    font-size: var(--t-xs);
    color: var(--ink-4);
    margin: 0;
  }
  .ladder-foot { padding-left: 2px; }

  /* ── Ladder ── */
  .rungs {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .rung {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    min-width: 0;
  }
  .rung.muted { opacity: 0.55; }
  .rung-top {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s-2) var(--s-3);
    min-width: 0;
  }
  .rung-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    min-width: 96px;
  }
  .dial-wrap.tight .dial { width: 64px; }

  /* ── Warnings — amber dot + plain sentence, never a banner ── */
  .warn-link { color: var(--cwc-cobalt-2); font-weight: 600; text-decoration: none; }
  .warn-link:hover { text-decoration: underline; }
  .warn {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    line-height: 1.5;
    margin: 0;
  }
  .warn-dot { background: var(--amber); margin-top: 5px; }
  .warn strong { color: var(--ink-1); font-weight: 600; }

  .guard-read {
    font-size: var(--t-sm);
    color: var(--ink-2);
    line-height: 1.5;
    max-width: 66ch;
    margin: 0;
  }

  /* Rail stays neutral — semantic colour on this screen is a dot, never a
     surface, a border or a block of text. */
  .note {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: var(--t-sm);
    color: var(--ink-2);
    line-height: 1.55;
    max-width: 68ch;
    padding-left: var(--s-3);
    border-left: 1px solid var(--line-2);
    margin: 0;
  }
  .note-dot { background: var(--amber); margin-top: 7px; }

  /* ── smartParse dials ── */
  .tune {
    display: flex;
    align-items: center;
    gap: var(--s-4);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
    min-width: 0;
  }
  .tune-id { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }

  /* ── Log ── */
  .log { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .log-row {
    display: flex;
    align-items: baseline;
    gap: var(--s-3);
    padding: 9px 0;
    border-bottom: 1px solid var(--line);
    font-size: var(--t-xs);
    min-width: 0;
  }
  .log-what {
    flex: 1;
    min-width: 0;
    color: var(--ink-2);
    font-weight: 500;
    /* Truncation rail. */
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .log-move { color: var(--ink-1); font-weight: 600; white-space: nowrap; }
  .log-meta { color: var(--ink-4); white-space: nowrap; }

  /* ── Foot ── */
  .auto-foot {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
  }
  .auto-foot p {
    font-size: var(--t-xs);
    color: var(--ink-4);
    line-height: 1.6;
    max-width: 70ch;
    margin: 0;
  }

  /* ── Mobile: 375px. Every target clears 44px. ── */
  @media (max-width: 560px) {
    .auto { gap: var(--s-6); }
    .rule, .guard { padding: var(--s-3); }
    .rule-top { flex-wrap: wrap; }
    .state { width: 100%; padding-left: 50px; padding-top: 0; }
    .controls { gap: var(--s-3); }
    .ctl { flex: 1 1 100%; }
    .dial-wrap { width: 100%; }
    .dial { flex: 1; width: auto; min-width: 0; height: 44px; }
    .pick { max-width: none; width: 100%; height: 44px; }
    .reset, .default-tag { height: 44px; }
    /* The switch grows its hit area without growing its ink: the 38×22 track
       is painted by ::before, centred inside a 44px-tall transparent target. */
    .sw { height: 44px; padding: 11px 0; border: none; background: transparent; }
    .sw[aria-checked="true"] { background: transparent; }
    .sw::before {
      content: '';
      position: absolute;
      inset: 11px 0;
      border-radius: var(--r-pill);
      border: 1px solid var(--line-2);
      background: var(--bg-3);
      transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
    }
    .sw[aria-checked="true"]::before { background: var(--accent-solid); border-color: var(--accent-solid); }
    .sw-knob { top: 14px; }
    .sw-sm { height: 44px; padding: 12px 0; }
    .sw-sm::before { inset: 12px 0; }
    .sw-sm .sw-knob { top: 15px; }
    .rung-top { gap: var(--s-2); }
    .rung-name { min-width: 0; flex: 1; }
    .tune { flex-wrap: wrap; }
    .tune-id { flex: 1 1 100%; }
    .log-row { flex-wrap: wrap; gap: 4px var(--s-3); }
    .log-what { flex: 1 1 100%; }
  }

  @media (prefers-reduced-motion: reduce) {
    .sw, .sw-knob, .sw::before, .reset { transition: none; }
  }
</style>
