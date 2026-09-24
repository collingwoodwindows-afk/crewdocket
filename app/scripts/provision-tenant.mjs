#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// provision-tenant.mjs — turn a phone call into a working CrewDocket
// workspace, without anybody doing archaeology.
//
// ─── THE DEFECT ────────────────────────────────────────────────────────────
// Creating a new CrewDocket business is currently a manual archaeology
// exercise: mint an id from somewhere, guess the document shape, remember
// which fifteen identity fields must be written BEFORE the first invoice
// renders, remember that the compiled defaults are a real company's real
// e-transfer inbox and CRA number, remember that the A2P carrier filing takes
// WEEKS and therefore has to be started on the day of the call rather than at
// go-live. Every one of those is remembered or it is not, and the failure mode
// of forgetting the first one is a stranger's customer e-transferring their
// payment to collingwoodwindows@gmail.com. Interac auto-deposit takes it
// without a security question and it cannot be clawed back.
//
// ─── WHAT THIS SCRIPT DOES ─────────────────────────────────────────────────
//   1. MINT      a tenant id — `t_` + 10 chars, from `functions/controlPlane.js`
//                so there is exactly one minter. THE REGISTRY IS KEYED BY THIS
//                ID AND NEVER BY THE FIREBASE PROJECT ID. Where the data
//                physically lives is one mutable `placement` field, which is
//                what lets a tenant move from project-per-tenant to shared
//                infrastructure later WITHOUT losing their health history,
//                usage trend, support notes or the audit log of every time
//                anyone looked at their data.
//   2. REGISTER  a `tenants/{tenantId}` record in the CONTROL project, from
//                `newTenantRecord()` — one shape, defined once, server-side.
//   3. WORKSPACE create `{prefix}/data` and `{prefix}/quotes` in the TENANT's
//                own project, with the operator's identity written as REQUIRED
//                fields rather than defaulted ones, and their trade's starter
//                price book seeded from the trade pack they picked.
//   4. OWNER     set the `admin` role claim on their account (seedAdmin, the
//                break-glass path — the only one that works on a project with
//                no admin yet).
//   5. HAND OFF  record what still needs a human, with the two that take WEEKS
//                named and dated: their Twilio number + A2P 10DLC filing, and
//                their Stripe keys.
//
// ─── THE SAFETY MODEL ──────────────────────────────────────────────────────
// • DRY RUN BY DEFAULT. Nothing is written without --commit. Every stage
//   prints exactly what it would do first, and `--stage=plan` cannot write at
//   all regardless of flags.
// • IT REFUSES THE HOUSE. `cwc-pro-34d0f` is Collingwood Window Cleaning's
//   live book — a real company that runs on this code every day. It is never
//   a tenant, never the staging project and never the test bed. Passing it as
//   the tenant project aborts before the first read.
// • IT REFUSES AN INCOMPLETE IDENTITY, with no override flag. `missingIdentity()`
//   from `functions/tenant.js` is the gate, and if it is non-empty the script
//   prints the exact questions still to ask and exits. There is no --force,
//   deliberately: the one thing this script exists to guarantee is that a
//   workspace cannot be created in a state where a customer-facing document
//   has a hole in it or, worse, somebody else's answer in it.
// • A JOURNAL, not a heuristic. `tenantProvisioning/{tenantId}` in the control
//   project is written BEFORE the first side effect and advanced after each
//   one, so a re-run resumes rather than repeats and a crash can never mint a
//   second id for the same tenant. Modelled on
//   `v2/scripts/backfill-share-tokens.mjs`, for the same reasons.
// • CREATE, NEVER OVERWRITE. Every document write in the tenant's project
//   carries `currentDocument.exists=false`. A workspace that already exists is
//   reported and left completely alone — this script cannot damage a running
//   business even if it is pointed at one.
// • NOTHING IS SENT. No SMS, no email, no share link, no customer contact of
//   any kind, at any stage, with any flag. The covenant holds here too.
// • NO SAMPLE DATA. The workspace is seeded with SETTINGS ONLY — the identity
//   and the trade's price book. Not one client, job, quote or invoice row.
//   `docs/crewdocket-rollout.md` §7 is right that the failure mode of seeded
//   sample rows is an operator invoicing or texting a fake client for real,
//   and the store-layer refusal guard that would make it safe does not exist.
//   `v2/src/lib/seed.js` `starterRows()` is the guarded version for whoever
//   builds it; this script does not call it.
//
// ─── ORDER OF OPERATIONS ───────────────────────────────────────────────────
//     --stage=template                 print a blank intake file. No network.
//     --stage=selfcheck                the drift guards. No network, no creds.
//     --stage=plan --intake=t1.json    read-only. Prints every write.
//     --stage=apply --intake=t1.json --commit
//     --stage=verify --intake=t1.json  proves it, exit 2 if not clean
//     --stage=handoff --intake=t1.json what a human still owes, with dates
//
// ─── WHAT THIS SCRIPT DELIBERATELY DOES NOT DO ─────────────────────────────
// It does not create the Firebase project (a console action, and the REGION
// choice inside it is IRREVERSIBLE — see placementIssues()). It does not
// create the owner's Auth account (there is no admin on a fresh project to
// authorise it; Sam adds one user in the console, which is 60 seconds, and
// the operator sets their own password from the login screen's reset link so
// nobody else ever learns it). It does not deploy anything. It does not file
// anything with a carrier. It does not touch the marketing site.
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));      // v2/scripts
const REPO = path.join(HERE, '..', '..');

// ─── Constants ─────────────────────────────────────────────────────────────

/** Collingwood Window Cleaning's live project. NEVER a tenant, never staging,
 *  never the test bed. Mirrors HOUSE_PROJECT_ID in business.js and tenant.js;
 *  --stage=selfcheck asserts all three agree. */
export const HOUSE_PROJECT_ID = 'cwc-pro-34d0f';

/** The registry, in the CONTROL project. */
export const REGISTRY = 'tenants';

/** The journal, in the CONTROL project. Not in firestore.rules, so it is
 *  default-deny for every client — same posture as `shareMigrations`. */
export const JOURNAL = 'tenantProvisioning';

/** Journal stages, in order. A stage may only advance. */
export const STAGES = Object.freeze(['claimed', 'registered', 'workspace', 'owner', 'recorded', 'verified']);

// ─── The modules this script is the single caller of ───────────────────────
// Required rather than re-implemented, so there is one minter, one record
// shape, one intake list and one price book. Every duplication this script
// could have introduced is instead a selfcheck assertion.

const CP = require(path.join(REPO, 'functions', 'controlPlane.js'));
const TENANT = require(path.join(REPO, 'functions', 'tenant.js'));

/** ESM leaves of the browser bundle. Loaded lazily because `--stage=selfcheck`
 *  wants them and `--stage=template` does not. */
async function loadClientModules() {
  const [business, trades, kits, registry] = await Promise.all([
    import(pathToFileURL(path.join(REPO, 'v2', 'src', 'lib', 'business.js')).href),
    import(pathToFileURL(path.join(REPO, 'v2', 'src', 'lib', 'trades.js')).href),
    import(pathToFileURL(path.join(REPO, 'v2', 'src', 'lib', 'starterKits.js')).href),
    import(pathToFileURL(path.join(REPO, 'v2', 'src', 'lib', 'tenantRegistry.svelte.js')).href),
  ]);
  return { business, trades, kits, registry };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE INTAKE FILE
//
// One JSON file per tenant, filled in ON THE CALL. It is the only input, it is
// diffable, it is reviewable before anything is written, and it is the thing
// `--stage=verify` scores the live world against months later.
// ═══════════════════════════════════════════════════════════════════════════

export const INTAKE_TEMPLATE = Object.freeze({
  _README: 'docs/RUNBOOK-TENANT.md walks this file field by field, in the order you ask for them on the phone.',

  // ── where it lives (Sam decides, before the Firebase database is created) ─
  controlProject: 'crewdocket',
  tenantProject: 'crewdocket-t-REPLACE',
  region: 'northamerica-northeast1',
  appOrigin: 'https://REPLACE.crewdocket.com',
  fnBase: '',                       // blank → derived as https://us-central1-<tenantProject>.cloudfunctions.net
  dataPrefix: 'cwc',
  mode: 'dedicated',

  // ── who they are (the operator answers; every one of these is REQUIRED) ──
  business: {
    name: '',
    legalName: '',
    tagline: '',
    ownerName: '',
    ownerFirstName: '',
    signoff: '',
    phone: '',
    phoneE164: '',
    email: '',
    etransferEmail: '',
    website: '',
    businessNumber: '',
    taxRegistered: null,            // true + businessNumber, or false. Not blank.
    hasWebsite: null                // false is an answer; blank is not
  },

  // ── how they work ────────────────────────────────────────────────────────
  trade: 'window-cleaning',         // a TRADE_KEYS member
  taxRate: 0.13,                    // 0 if taxRegistered === false
  crewPct: 0.3,
  timezone: 'America/Toronto',

  // ── the account ──────────────────────────────────────────────────────────
  owner: {
    email: '',                      // a REAL deliverable address — the reset
    displayName: ''                 // link on the login screen goes here
  },

  // ── commercial ───────────────────────────────────────────────────────────
  plan: { tier: 'founding', priceCents: 8900, currency: 'CAD' }
});

export function readIntake(file) {
  if (!file) throw new Error('--intake=<file.json> is required for this stage. Run --stage=template to print a blank one.');
  const p = path.resolve(process.cwd(), file);
  if (!fs.existsSync(p)) throw new Error(`intake file not found: ${p}`);
  let json;
  try { json = JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { throw new Error(`intake file is not valid JSON (${e.message})`); }
  return { path: p, intake: json };
}

/**
 * Everything structurally wrong with an intake, worst first.
 *
 * Separate from the identity gate on purpose: this catches "you pointed it at
 * the wrong project", the identity gate catches "you did not finish the call".
 * A `stop` blocks --commit; a `warn` prints and continues.
 */
export function intakeIssues(intake, registryMod) {
  const i = intake || {};
  const out = [];
  const stop = (field, message) => out.push({ field, severity: 'stop', message });
  const warn = (field, message) => out.push({ field, severity: 'warn', message });

  if (!i.controlProject) stop('controlProject', 'no control project — there is nowhere to put the registry record.');
  if (!i.tenantProject) stop('tenantProject', 'no tenant project — there is nowhere to put the workspace.');

  // THE PRIME DIRECTIVE.
  if (i.tenantProject === HOUSE_PROJECT_ID) {
    stop('tenantProject', 'cwc-pro-34d0f is Collingwood Window Cleaning — a real company\'s live book. It is NEVER a tenant and never the test bed.');
  }
  if (i.controlProject === HOUSE_PROJECT_ID) {
    stop('controlProject', 'the control plane does not live in the house\'s project. See docs/control-plane.md §1.1.');
  }
  if (i.controlProject && i.controlProject === i.tenantProject) {
    warn('tenantProject', 'the control project and the tenant project are the same. Fine for the first proving run on staging; wrong for a paying tenant, because the console would then hold an IAM role inside a tenant\'s data (docs/control-plane.md §4.2).');
  }

  // Placement, scored by the registry's own rule set — including the one
  // irreversible field in the whole path.
  const placementProblems = registryMod.placementIssues({
    mode: i.mode || 'dedicated',
    projectId: i.tenantProject || '',
    dataPrefix: i.dataPrefix || 'cwc',
    region: i.region || '',
    appOrigin: i.appOrigin || ''
  }, { houseProjectId: HOUSE_PROJECT_ID });
  for (const p of placementProblems) out.push(p);

  const owner = (i.owner && typeof i.owner === 'object') ? i.owner : {};
  if (!TENANT.coerceEmailish(owner.email)) {
    stop('owner.email', 'the owner account needs a REAL deliverable address. The login screen\'s reset link is how they set their own password, and it cannot reach an @cwc-pro.local username.');
  }

  // ── The tax pair. These two fields are only correct together. ───────────
  const biz = (i.business && typeof i.business === 'object') ? i.business : {};
  if (typeof i.taxRate === 'number' && i.taxRate > 0 && biz.taxRegistered === false) {
    stop('taxRate', 'taxRegistered is false but the tax rate is above zero. An unregistered business that charges tax is collecting money it cannot remit — set taxRate to 0.');
  }
  if (biz.taxRegistered === true && !String(biz.businessNumber || '').trim()) {
    stop('business.businessNumber', 'taxRegistered is true but no number was given. Their customer claims an input tax credit against a registration number that is not on the invoice.');
  }
  if (biz.taxRegistered !== true && biz.taxRegistered !== false) {
    stop('business.taxRegistered', 'unanswered. "Are you registered for GST/HST?" has two answers and neither of them is blank — the consequences of guessing wrong land on their customer\'s tax return.');
  }

  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// Firestore REST transport
//
// Injectable so the stages can be driven by a stub with no network. Values are
// encoded here rather than through the Admin SDK because this script must run
// against TWO DIFFERENT PROJECTS in one process, and the Admin SDK's default
// app is a single global — the exact shape of bug that writes tenant B's
// workspace into tenant A's project.
// ═══════════════════════════════════════════════════════════════════════════

export function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === 'object') {
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      if (val === undefined) continue;
      fields[k] = toValue(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

export function toFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined) continue;
    fields[k] = toValue(v);
  }
  return fields;
}

export function fromValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields || {});
  return null;
}

export function fromFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = fromValue(v);
  return out;
}

export function createRestClient({ projectId, accessToken, fetchImpl = globalThis.fetch }) {
  if (!projectId) throw new Error('createRestClient: projectId is required');
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  const headers = { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' };

  async function call(method, url, body) {
    const res = await fetchImpl(url, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* keep raw */ }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Firestore returned ${res.status} on ${projectId}. The token is expired or has no access to that project.\n` +
        `Run \`firebase login --reauth\` (or export GOOGLE_OAUTH_ACCESS_TOKEN=…) and confirm this account can see ${projectId}.\n${text.slice(0, 300)}`
      );
    }
    return { status: res.status, json, raw: text };
  }

  return {
    projectId,
    /** The one place a listing needs the raw header. Not a credential store —
     *  it is the same token the caller already handed in. */
    authHeader: headers.Authorization,
    async getDoc(collection, id) {
      const r = await call('GET', `${base}/${collection}/${encodeURIComponent(id)}`);
      if (r.status === 404) return null;
      if (r.status !== 200) throw new Error(`getDoc ${projectId}:${collection}/${id} → ${r.status} ${r.raw.slice(0, 200)}`);
      return { fields: r.json.fields || {}, updateTime: r.json.updateTime };
    },
    /** Create-only by default. `exists:false` is what makes every write in this
     *  script incapable of damaging an existing workspace. */
    async putDoc(collection, id, fields, { mustNotExist = true, updateMask = null } = {}) {
      const q = new URLSearchParams();
      if (updateMask) for (const p of updateMask) q.append('updateMask.fieldPaths', p);
      if (mustNotExist) q.set('currentDocument.exists', 'false');
      const r = await call('PATCH', `${base}/${collection}/${encodeURIComponent(id)}?${q}`, { fields });
      if (r.status === 200) return { ok: true, updateTime: r.json.updateTime };
      const exists = r.status === 400 || r.status === 409;
      if (mustNotExist && exists && /exist|FAILED_PRECONDITION/i.test(r.raw)) {
        return { ok: false, existed: true };
      }
      throw new Error(`putDoc ${projectId}:${collection}/${id} → ${r.status} ${r.raw.slice(0, 300)}`);
    }
  };
}

// ─── Credentials ───────────────────────────────────────────────────────────

export function readAccessToken(opts) {
  if (opts && opts.token) return opts.token;
  if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN) return process.env.GOOGLE_OAUTH_ACCESS_TOKEN;
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const p = path.join(home, '.config', 'configstore', 'firebase-tools.json');
  if (!fs.existsSync(p)) {
    throw new Error(`No credentials. Expected ${p} (run \`firebase login\`) or --token=… / GOOGLE_OAUTH_ACCESS_TOKEN.`);
  }
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  const t = cfg && cfg.tokens && cfg.tokens.access_token;
  if (!t) throw new Error('firebase-tools.json has no tokens.access_token — run `firebase login --reauth`.');
  return t;
}

/** The break-glass secret for `provisionUser`. Never read from a file, never
 *  echoed, never journalled. Absent → the owner step is SKIPPED and reported
 *  as an owner action, which is a correct outcome, not a failure. */
export function readProvisionKey(opts) {
  return (opts && opts.provisionKey) || process.env.CWC_PROVISION_SECRET || '';
}

// ═══════════════════════════════════════════════════════════════════════════
// THE PLAN — read-only, and the single source every stage acts from, so a dry
// run and a commit make byte-identical decisions.
// ═══════════════════════════════════════════════════════════════════════════

const nowIso = () => new Date().toISOString();

export function fnBaseFor(intake) {
  const explicit = String((intake && intake.fnBase) || '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  return `https://us-central1-${intake.tenantProject}.cloudfunctions.net`;
}

/**
 * Build everything that would be written. Pure apart from the id mint (which
 * is only reached when the journal has no id yet) and the clock.
 */
export async function buildPlan({ intake, journal, mods, now = nowIso() }) {
  const { kits, registry } = mods;

  // 1. THE ID. Reused from the journal on a resume — NEVER minted twice.
  const tenantId = (journal && journal.tenantId) || CP.mintTenantId();

  // 2. PLACEMENT. The only place a project id is allowed to live on a record.
  const placement = CP.newPlacement({
    mode: intake.mode || 'dedicated',
    projectId: intake.tenantProject,
    dataPrefix: intake.dataPrefix || 'cwc',
    region: intake.region,
    appOrigin: intake.appOrigin
  });

  const biz = (intake.business && typeof intake.business === 'object') ? intake.business : {};

  // 3. THE REGISTRY RECORD. One shape, defined once, server-side.
  const record = CP.newTenantRecord({
    tenantId,
    now,
    businessName: biz.name,
    legalName: biz.legalName,
    trade: intake.trade,
    ownerName: biz.ownerName,
    timezone: intake.timezone,
    ownerEmail: (intake.owner && intake.owner.email) || '',
    ownerPhoneE164: biz.phoneE164,
    billingEmail: (intake.owner && intake.owner.email) || '',
    tier: (intake.plan && intake.plan.tier) || undefined,
    priceCents: (intake.plan && intake.plan.priceCents) || undefined,
    currency: (intake.plan && intake.plan.currency) || undefined,
    placement
  });
  // The two facts the checklist starts with: the region has been decided (it
  // is in the intake and it is about to become immutable), and the clock the
  // operator cares about starts now.
  record.provisioning.checklist.region = !!placement.region;
  record.provisioning.startedAt = now;
  record.provisioning.blockedOn = registry.PROVISIONING_GATES
    .filter((g) => !record.provisioning.checklist[g.key])
    .map((g) => g.key);

  // 4. THE WORKSPACE SETTINGS. Identity REQUIRED, never defaulted.
  const built = TENANT.newWorkspaceSettings({
    tenantId,
    business: biz,
    trade: intake.trade,
    taxRate: intake.taxRate,
    crewPct: intake.crewPct,
    taxRegistered: biz.taxRegistered
  });

  // 5. THE TRADE PACK. Settings only — a price book, not a book of customers.
  //    Templates are deliberately not seeded: getTemplates() uses the stored
  //    list WHOLESALE when it is non-empty, so writing a partial list would
  //    delete the compiled defaults the operator would otherwise inherit.
  const kitPlan = kits.kitApplyPlan(intake.trade, { includeTemplates: false });
  const settings = { ...built.settings };
  if (kitPlan.write && kitPlan.write.settings && kitPlan.write.settings.pricing) {
    settings.pricing = kitPlan.write.settings.pricing;
  }

  // 6. THE DOCUMENTS. blankSeed()'s shape, written literally rather than
  //    imported: v2/src/lib/seed.js reads import.meta.env at module scope and
  //    cannot be loaded by plain node. The shape is asserted against it by
  //    --stage=selfcheck, so this copy cannot drift silently.
  const data = {
    clients: [], jobs: [], invoices: [], formspreeLeads: [], commercialJobs: [],
    payments: [], templates: [], cleanerExtras: [], payoutRecords: [], crewRoster: [],
    contractorBatches: [], contractorJobs: [], recurringSeries: [], campaigns: [],
    cleanerRateBands: {}, blockedDays: [], activityLog: [],
    settings,
    nextClientId: 1, nextJobId: 1, nextInvoiceNum: 1001,
    savedAt: now
  };
  const quotes = { quotes: [], nextQuoteNum: 1001, updatedAt: now };

  const gaps = TENANT.missingIdentity({ tenant: { id: tenantId }, business: settings.business || {} }, { house: false });
  const answers = TENANT.intakeAnswers({ tenant: { id: tenantId }, business: { ...(settings.business || {}), taxRegistered: biz.taxRegistered, hasWebsite: biz.hasWebsite } });

  return {
    tenantId, placement, record, settings, data, quotes,
    prefix: placement.dataPrefix,
    fnBase: fnBaseFor(intake),
    ownerEmail: (intake.owner && intake.owner.email) || '',
    kit: {
      id: kitPlan.kitId,
      services: Object.keys((kitPlan.write.settings.pricing || {}).catalog || {}).length,
      needsPrice: kitPlan.needsPrice.map((s) => s.label),
      mustConfirm: kitPlan.mustConfirm,
      notes: kitPlan.notes
    },
    identity: { gaps, answers, warnings: built.warnings },
    now
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE JOURNAL
// ═══════════════════════════════════════════════════════════════════════════

export function journalFields(entry) {
  return toFields({
    tenantId: entry.tenantId,
    stage: entry.stage,
    controlProject: entry.controlProject || '',
    tenantProject: entry.tenantProject || '',
    intakeFile: entry.intakeFile || '',
    claimedAt: entry.claimedAt || '',
    registeredAt: entry.registeredAt || '',
    workspaceAt: entry.workspaceAt || '',
    ownerAt: entry.ownerAt || '',
    recordedAt: entry.recordedAt || '',
    verifiedAt: entry.verifiedAt || '',
    note: entry.note || ''
  });
}

/** Find an existing journal entry for this intake, so a re-run resumes.
 *  Keyed by tenant PROJECT, because that is the only stable fact before the
 *  id exists. One tenant project holds one tenant, by construction. */
export async function findJournal(control, tenantProject) {
  // The journal is small (one document per tenant ever provisioned) and this
  // runs once per invocation, so a full read beats an index nobody created.
  const ids = await listIds(control, JOURNAL);
  for (const id of ids) {
    const d = await control.getDoc(JOURNAL, id);
    if (!d) continue;
    const e = fromFields(d.fields);
    if (e.tenantProject === tenantProject) return e;
  }
  return null;
}

/**
 * Every document id in a collection. Paginates to exhaustion: a partial
 * listing here would fail to find an existing journal entry, and the script
 * would then mint a SECOND tenant id for a tenant that already has one — the
 * one unrecoverable mistake in this whole path, because the health history
 * and the audit log stay attached to the first.
 */
async function listIds(client, collection) {
  const base = `https://firestore.googleapis.com/v1/projects/${client.projectId}/databases/(default)/documents/${collection}`;
  const ids = [];
  let pageToken = '';
  for (let page = 0; page < 200; page++) {
    const q = new URLSearchParams({ pageSize: '300' });
    q.set('mask.fieldPaths', '__name__');
    if (pageToken) q.set('pageToken', pageToken);
    const res = await globalThis.fetch(`${base}?${q}`, { headers: { Authorization: client.authHeader } });
    if (res.status === 404) return ids;                       // collection does not exist yet
    if (res.status !== 200) {
      const text = await res.text().catch(() => '');
      throw new Error(`listIds ${client.projectId}:${collection} → ${res.status} ${text.slice(0, 200)}`);
    }
    const json = await res.json().catch(() => null);
    for (const d of ((json && json.documents) || [])) ids.push(d.name.split('/').pop());
    pageToken = (json && json.nextPageToken) || '';
    if (!pageToken) return ids;
  }
  throw new Error(`listIds ${collection}: pagination did not terminate — refusing to act on a partial listing`);
}

// ═══════════════════════════════════════════════════════════════════════════
// SELFCHECK — the drift guards
//
// Four copies of the provisioning gate list and two copies of the intake list
// exist because they live in different runtimes. That is unavoidable. What is
// avoidable is finding out they disagree from a customer.
// ═══════════════════════════════════════════════════════════════════════════

export async function selfcheck(mods) {
  const { business, trades, kits, registry } = mods;
  const results = [];
  const check = (name, cond, detail = '') => results.push({ name, ok: !!cond, detail });

  // 1. The house project id, in three files.
  check('HOUSE_PROJECT_ID agrees with business.js', business.HOUSE_PROJECT_ID === HOUSE_PROJECT_ID,
    `${business.HOUSE_PROJECT_ID} vs ${HOUSE_PROJECT_ID}`);
  check('HOUSE_PROJECT_ID agrees with functions/tenant.js', TENANT.HOUSE_PROJECT_ID === HOUSE_PROJECT_ID,
    `${TENANT.HOUSE_PROJECT_ID} vs ${HOUSE_PROJECT_ID}`);

  // 2. The tenant id shape, in three files.
  check('TENANT_ID_RE agrees: controlPlane vs tenantRegistry',
    String(CP.TENANT_ID_RE) === String(registry.TENANT_ID_RE), String(CP.TENANT_ID_RE));
  check('TENANT_ID_RE agrees: controlPlane vs functions/tenant.js',
    String(CP.TENANT_ID_RE) === String(TENANT.TENANT_ID_RE), String(TENANT.TENANT_ID_RE));
  check('the reserved legacy tenant id is well-formed',
    CP.isTenantId(TENANT.LEGACY_TENANT_ID), TENANT.LEGACY_TENANT_ID);

  // 3. THE PROVISIONING GATES, in four places.
  const cpKeys = Object.keys(CP.newTenantRecord({ businessName: 'x' }).provisioning.checklist).sort();
  const regKeys = registry.PROVISIONING_GATE_KEYS.slice().sort();
  const tenKeys = TENANT.HUMAN_WORK_KEYS.slice().sort();
  check('gates agree: controlPlane vs tenantRegistry', JSON.stringify(cpKeys) === JSON.stringify(regKeys),
    `${cpKeys.join(',')} vs ${regKeys.join(',')}`);
  check('gates agree: controlPlane vs functions/tenant.js', JSON.stringify(cpKeys) === JSON.stringify(tenKeys),
    `${cpKeys.join(',')} vs ${tenKeys.join(',')}`);

  const opsPath = path.join(REPO, 'v2', 'src', 'routes', 'ops', 'Provision.svelte');
  if (fs.existsSync(opsPath)) {
    const src = fs.readFileSync(opsPath, 'utf8');
    const opsKeys = [...src.matchAll(/\{\s*key:\s*'([a-zA-Z0-9]+)'\s*,\s*label:/g)].map((m) => m[1]).sort();
    check('gates agree: controlPlane vs the ops Provision screen',
      JSON.stringify(cpKeys) === JSON.stringify(opsKeys), `${cpKeys.join(',')} vs ${opsKeys.join(',')}`);
  } else {
    check('the ops Provision screen exists to compare against', false, opsPath);
  }

  // 4. THE INTAKE LIST vs the fields business.js will render as a hole.
  const facing = business.CUSTOMER_FACING_KEYS.slice().sort();
  const intake = TENANT.TENANT_INTAKE_KEYS.slice().sort();
  check('every customer-facing identity field has an intake question',
    JSON.stringify(facing) === JSON.stringify(intake),
    `business.js ${facing.join(',')} vs tenant.js ${intake.join(',')}`);

  // 5. The workspace shape vs seed.js's blankSeed(). seed.js cannot be
  //    imported under plain node (it reads import.meta.env at module scope),
  //    so the keys are read out of its source.
  const seedPath = path.join(REPO, 'v2', 'src', 'lib', 'seed.js');
  const seedSrc = fs.readFileSync(seedPath, 'utf8');
  const blank = seedSrc.slice(seedSrc.indexOf('export function blankSeed()'));
  const dataBlock = blank.slice(blank.indexOf('data: {'), blank.indexOf('quotes: {'));
  const seedKeys = [...dataBlock.matchAll(/^\s{6}([a-zA-Z][a-zA-Z0-9]*):/gm)].map((m) => m[1]).sort();
  const planKeys = Object.keys({
    clients: 0, jobs: 0, invoices: 0, formspreeLeads: 0, commercialJobs: 0, payments: 0,
    templates: 0, cleanerExtras: 0, payoutRecords: 0, crewRoster: 0, contractorBatches: 0,
    contractorJobs: 0, recurringSeries: 0, campaigns: 0, cleanerRateBands: 0, blockedDays: 0,
    activityLog: 0, settings: 0, nextClientId: 0, nextJobId: 0, nextInvoiceNum: 0, savedAt: 0
  }).sort();
  check('the workspace document has exactly blankSeed()\'s top-level keys',
    JSON.stringify(seedKeys) === JSON.stringify(planKeys),
    `seed.js ${seedKeys.join(',')} vs script ${planKeys.join(',')}`);

  // 6. Every trade has a starter kit, and every kit is structurally sound.
  for (const key of trades.TRADE_KEYS) {
    const kit = kits.starterKit(key);
    check(`trade '${key}' has a starter kit`, !!kit, kit ? '' : 'no kit');
  }
  const kitProblems = kits.allKitIssues();
  check('every starter kit is structurally sound',
    Array.isArray(kitProblems) ? kitProblems.length === 0 : Object.keys(kitProblems || {}).length === 0,
    JSON.stringify(kitProblems).slice(0, 300));

  // 7. The workspace settings builder never invents a value.
  const empty = TENANT.newWorkspaceSettings({ tenantId: 't_a1b2c3d4e5' });
  const leaked = JSON.stringify(empty.settings);
  for (const literal of ['Collingwood', 'collingwoodwindows', 'Sam Cullen', '6475619500', '705581569']) {
    check(`an empty intake writes no '${literal}'`, !leaked.includes(literal), leaked.slice(0, 200));
  }
  check('an empty intake is refused', empty.ok === false, JSON.stringify(empty.missing));

  return results;
}

// ═══════════════════════════════════════════════════════════════════════════
// STAGES
// ═══════════════════════════════════════════════════════════════════════════

const log = (...a) => console.log(...a);

function printPlan(plan, intake) {
  log(`  tenant id      ${plan.tenantId}          (minted here; NEVER the project id)`);
  log(`  placement      ${plan.placement.mode} · ${plan.placement.projectId} · ${plan.placement.region || 'NO REGION'}`);
  log(`  workspace      ${plan.prefix}/data + ${plan.prefix}/quotes  in ${plan.placement.projectId}`);
  log(`  registry       ${REGISTRY}/${plan.tenantId}  in ${intake.controlProject}`);
  log(`  app            ${plan.placement.appOrigin || '—'}`);
  log(`  functions      ${plan.fnBase}`);
  log('');
  log(`  business       ${(plan.settings.business || {}).name || '—'}`);
  log(`  trade          ${intake.trade}  ·  starter price book: ${plan.kit.services} services, ${plan.kit.needsPrice.length} still need a price`);
  log(`  owner account  ${plan.ownerEmail || '—'}`);
  log('');
  log('  identity answers:');
  for (const a of plan.identity.answers) {
    const mark = a.state === 'answered' ? '✓' : a.state === 'declined' ? '·' : a.state === 'pending' ? '⏳' : '✗';
    log(`    ${mark} ${a.key.padEnd(16)} ${a.state}${a.blocking ? '   ← BLOCKING' : ''}`);
  }
  for (const w of plan.identity.warnings) log(`  ! ${w}`);
  log('');
  log('  rows written: NONE. Settings only — no sample clients, jobs, quotes or invoices.');
}

export async function stageApply({ control, tenant, plan, intake, journal, opts }) {
  const commit = !!opts.commit;
  const mark = (stage, extra) => ({
    tenantId: plan.tenantId, stage,
    controlProject: intake.controlProject, tenantProject: intake.tenantProject,
    intakeFile: opts.intake || '',
    claimedAt: (journal && journal.claimedAt) || plan.now,
    ...extra
  });
  let entry = journal || null;
  const done = (stage) => entry && STAGES.indexOf(entry.stage) >= STAGES.indexOf(stage);

  // ── 1. CLAIM. Written before the first side effect, so a crash leaves a
  //       resumable state and the id can never be minted twice. ────────────
  if (!done('claimed')) {
    log(`  ${commit ? '→' : 'would'} journal claim  ${JOURNAL}/${plan.tenantId}`);
    if (commit) {
      const r = await control.putDoc(JOURNAL, plan.tenantId, journalFields(mark('claimed')), { mustNotExist: !entry });
      if (!r.ok && r.existed) log('    (journal already existed — resuming)');
      entry = mark('claimed');
    }
  } else log(`  ~ claim already journalled`);

  // ── 2. REGISTRY RECORD, in the control project. ─────────────────────────
  if (!done('registered')) {
    log(`  ${commit ? '→' : 'would'} create        ${REGISTRY}/${plan.tenantId} in ${control.projectId}`);
    if (commit) {
      const r = await control.putDoc(REGISTRY, plan.tenantId, toFields(plan.record));
      if (!r.ok && r.existed) log('    (registry record already existed — left untouched)');
      entry = mark('registered', { registeredAt: nowIso() });
      await control.putDoc(JOURNAL, plan.tenantId, journalFields(entry), { mustNotExist: false });
    }
  } else log(`  ~ registry record already created`);

  // ── 3. THE WORKSPACE, in the tenant's own project. ──────────────────────
  //     `exists:false` on both writes. If either already exists, this script
  //     stops rather than touching a workspace somebody may be using.
  if (!done('workspace')) {
    log(`  ${commit ? '→' : 'would'} create        ${plan.prefix}/data + ${plan.prefix}/quotes in ${tenant.projectId}`);
    if (commit) {
      const d = await tenant.putDoc(plan.prefix, 'data', toFields(plan.data));
      if (!d.ok && d.existed) {
        throw new Error(
          `${plan.prefix}/data already exists in ${tenant.projectId}. This script never overwrites a workspace.\n` +
          `If that document belongs to this tenant, the provisioning is already done — run --stage=verify.\n` +
          `If it belongs to somebody else, you are pointed at the wrong project.`
        );
      }
      const q = await tenant.putDoc(plan.prefix, 'quotes', toFields(plan.quotes));
      if (!q.ok && q.existed) log('    (quotes document already existed — left untouched)');
      entry = mark('workspace', { registeredAt: entry && entry.registeredAt, workspaceAt: nowIso() });
      await control.putDoc(JOURNAL, plan.tenantId, journalFields(entry), { mustNotExist: false });
    }
  } else log(`  ~ workspace already created`);

  // ── 4. THE OWNER'S ROLE CLAIM. ──────────────────────────────────────────
  //     `seedAdmin` is the only path that works on a project with no admin,
  //     and it only SETS A CLAIM on an account that already exists — Sam adds
  //     the user in the Firebase console (60 seconds) and the operator sets
  //     their own password from the login screen's reset link, so nobody else
  //     ever learns it.
  const key = readProvisionKey(opts);
  if (!done('owner')) {
    if (!key) {
      log(`  ! owner claim SKIPPED — no CWC_PROVISION_SECRET. This becomes an owner action; see --stage=handoff.`);
    } else {
      log(`  ${commit ? '→' : 'would'} seedAdmin      ${plan.ownerEmail} via ${plan.fnBase}/provisionUser`);
      if (commit) {
        const res = await globalThis.fetch(`${plan.fnBase}/provisionUser`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-cwc-provision-key': key },
          body: JSON.stringify({ action: 'seedAdmin', username: plan.ownerEmail })
        });
        const body = await res.json().catch(() => ({}));
        if (res.status === 200 && body.ok) {
          log(`    ✓ ${plan.ownerEmail} now holds the admin role claim`);
        } else if (res.status === 409) {
          log(`    ~ an admin already exists on ${tenant.projectId} — nothing to seed`);
        } else if (res.status === 404) {
          throw new Error(
            `No Firebase Auth account for ${plan.ownerEmail} in ${tenant.projectId}.\n` +
            `Create it first: Firebase console → Authentication → Users → Add user, with that exact address.\n` +
            `Then re-run this stage. (seedAdmin sets a claim; it never creates an account.)`
          );
        } else {
          throw new Error(`seedAdmin → ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
        }
        entry = mark('owner', { registeredAt: entry && entry.registeredAt, workspaceAt: entry && entry.workspaceAt, ownerAt: nowIso() });
        await control.putDoc(JOURNAL, plan.tenantId, journalFields(entry), { mustNotExist: false });
      }
    }
  } else log(`  ~ owner claim already set`);

  // ── 5. RECORD WHAT STILL NEEDS A HUMAN. ─────────────────────────────────
  if (commit && entry && !done('recorded')) {
    entry = mark('recorded', {
      registeredAt: entry.registeredAt, workspaceAt: entry.workspaceAt, ownerAt: entry.ownerAt,
      recordedAt: nowIso(),
      note: 'blocked on: ' + plan.record.provisioning.blockedOn.join(', ')
    });
    await control.putDoc(JOURNAL, plan.tenantId, journalFields(entry), { mustNotExist: false });
  }

  return entry;
}

export async function stageVerify({ control, tenant, plan, mods }) {
  const { registry } = mods;
  const problems = [];
  const say = (ok, line) => log(`  ${ok ? '✓' : '✗'} ${line}`);

  const reg = await control.getDoc(REGISTRY, plan.tenantId);
  say(!!reg, `registry record ${REGISTRY}/${plan.tenantId}`);
  if (!reg) problems.push('no registry record');

  const ws = await tenant.getDoc(plan.prefix, 'data');
  say(!!ws, `workspace ${plan.prefix}/data in ${tenant.projectId}`);
  if (!ws) problems.push('no workspace document');

  if (ws) {
    const doc = fromFields(ws.fields);
    const settings = doc.settings || {};

    const marker = TENANT.tenantMarker(settings);
    say(marker === plan.tenantId, `settings.tenant.id === ${plan.tenantId}${marker ? '' : ' (MISSING — the workspace could inherit the house identity)'}`);
    if (marker !== plan.tenantId) problems.push('tenant marker missing or wrong');

    const gaps = TENANT.missingIdentity(settings, { house: false });
    say(gaps.length === 0, gaps.length === 0
      ? 'every required identity field is answered'
      : `${gaps.length} identity field(s) still unanswered: ${gaps.map((g) => g.key).join(', ')}`);
    if (gaps.length) problems.push('identity incomplete');

    // The one that matters most: nothing of the house's identity is in here.
    const raw = JSON.stringify(settings);
    for (const literal of ['collingwoodwindows@gmail.com', 'Collingwood Window Cleaning', '705581569', '6475619500', 'Sam Cullen']) {
      const clean = !raw.includes(literal);
      say(clean, `no '${literal}' in this tenant's settings`);
      if (!clean) problems.push(`house literal '${literal}' leaked into the tenant workspace`);
    }

    // A provisioned workspace has no rows. If it has, somebody seeded sample
    // data or the operator has started work — either way, say so.
    const rowCounts = ['clients', 'jobs', 'invoices', 'campaigns']
      .map((k) => `${k}:${Array.isArray(doc[k]) ? doc[k].length : '?'}`).join(' ');
    log(`  · rows ${rowCounts}`);

    const services = Object.keys(((settings.pricing || {}).catalog) || {}).length;
    say(services > 0, `price book seeded (${services} services)`);
    if (!services) problems.push('no price book');
  }

  if (reg) {
    const record = registry.normalizeTenantRecord(fromFields(reg.fields));
    const leaks = registry.findProjectIdLeaks(record, [tenant.projectId, control.projectId]);
    say(leaks.length === 0, leaks.length === 0
      ? 'no project id anywhere outside placement'
      : `project id leaked at: ${leaks.map((l) => l.path).join(', ')}`);
    if (leaks.length) problems.push('project id leaked outside placement');

    const state = registry.provisioningState(record, Date.now());
    log(`  · provisioning ${state.phrase}`);
    log(`  · capabilities ${Object.entries(state.capabilities).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'}`);
  }

  return problems;
}

export function printHandoff(plan, mods) {
  const { registry } = mods;
  const record = registry.normalizeTenantRecord(plan.record);
  const state = registry.provisioningState(record, Date.now());

  log('');
  log('  ══ WHAT STILL NEEDS A HUMAN ═════════════════════════════════════════');
  log('');
  log('  START THESE TODAY. The two A2P lines are a carrier queue measured in');
  log('  WEEKS and nothing in this codebase shortens them. Filed on the day of');
  log('  the call they run while the operator learns the app; filed at go-live');
  log('  they ARE the go-live date.');
  log('');
  for (const gate of state.blocking) {
    const [lo, hi] = gate.days;
    const time = lo === hi ? (lo === 0 ? 'same day' : `${lo}d`) : `${lo}–${hi}d`;
    log(`  ▸ ${gate.label}`);
    log(`      who   ${gate.owner}`);
    log(`      when  ${gate.startAt}   (${time})`);
    log(`      why   ${gate.why}`);
    log(`      until then, no: ${gate.blocks.join(', ')}`);
    log('');
  }
  log('  WHAT WORKS RIGHT NOW, with none of the above finished:');
  log('    quote → schedule → complete → invoice → get paid by e-transfer.');
  log('    Zero integrations, zero secrets, zero approval queues.');
  log('');
  if (plan.kit.needsPrice.length) {
    log(`  BEFORE THE FIRST QUOTE — ${plan.kit.needsPrice.length} services in their starter book have no price:`);
    for (const s of plan.kit.needsPrice) log(`    · ${s}`);
    log('');
  }
  if (plan.kit.mustConfirm.length) {
    log('  CONFIRM WITH THE OPERATOR BEFORE ANYTHING GOES TO A CUSTOMER:');
    for (const s of plan.kit.mustConfirm) log(`    · ${s}`);
    log('');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// main()
// ═══════════════════════════════════════════════════════════════════════════

export function parseArgs(argv) {
  const o = { stage: 'plan', commit: false, intake: null, token: null, provisionKey: null };
  for (const a of argv) {
    if (a === '--commit') o.commit = true;
    else if (a.startsWith('--stage=')) o.stage = a.slice(8);
    else if (a.startsWith('--intake=')) o.intake = a.slice(9);
    else if (a.startsWith('--token=')) o.token = a.slice(8);
    else if (a.startsWith('--provision-key=')) o.provisionKey = a.slice(16);
  }
  return o;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);

  if (opts.stage === 'template') {
    console.log(JSON.stringify(INTAKE_TEMPLATE, null, 2));
    return;
  }

  const mods = await loadClientModules();

  log('');
  log('  ══ provision-tenant ═════════════════════════════════════════════════');
  log(`  stage ${opts.stage} · ${opts.commit ? 'COMMIT (writes are real)' : 'DRY RUN (no writes)'}`);
  log('');

  if (opts.stage === 'selfcheck') {
    const results = await selfcheck(mods);
    let bad = 0;
    for (const r of results) {
      if (!r.ok) { bad++; log(`  ✗ ${r.name}`); if (r.detail) log(`      ${r.detail}`); }
    }
    log(`  ${results.length - bad} passed, ${bad} failed`);
    if (bad) { log('\n  ✗ DRIFT — one of the duplicated contracts has moved. Fix it before provisioning anything.'); process.exitCode = 2; }
    else log('\n  ✓ every duplicated contract agrees.');
    return;
  }

  const { intake, path: intakePath } = readIntake(opts.intake);
  log(`  intake ${intakePath}`);
  log('');

  // ── Structural gate. Nothing is read until the intake is sane. ───────────
  const issues = intakeIssues(intake, mods.registry);
  for (const p of issues) log(`  ${p.severity === 'stop' ? '✗' : '!'} ${p.field}: ${p.message}`);
  const stops = issues.filter((p) => p.severity === 'stop');
  if (stops.length) {
    log(`\n  ✗ ${stops.length} blocking problem(s) with the intake. Nothing was read and nothing was written.`);
    process.exitCode = 2;
    return;
  }
  if (issues.length) log('');

  const token = readAccessToken(opts);
  const control = createRestClient({ projectId: intake.controlProject, accessToken: token });
  const tenant = createRestClient({ projectId: intake.tenantProject, accessToken: token });

  const journal = await findJournal(control, intake.tenantProject);
  if (journal) log(`  resuming: journal ${JOURNAL}/${journal.tenantId} at stage '${journal.stage}'`);

  const plan = await buildPlan({ intake, journal, mods });
  printPlan(plan, intake);

  // ── THE IDENTITY GATE. No override flag, deliberately. ──────────────────
  if (plan.identity.gaps.length) {
    log('');
    log('  ✗ THE CALL IS NOT FINISHED. These are still unanswered, worst first:');
    log('');
    for (const g of plan.identity.gaps) {
      const q = TENANT.TENANT_INTAKE.find((f) => f.key === g.key);
      log(`    ${g.key}  (${g.severity})`);
      log(`      ask:  "${q ? q.ask : ''}"`);
      log(`      else: ${g.sees}`);
      log('');
    }
    log('  Nothing was written. Fill these in and run it again.');
    process.exitCode = 2;
    return;
  }

  if (opts.stage === 'plan') {
    log('\n  Read-only. Nothing was written.');
    printHandoff(plan, mods);
    return;
  }

  if (opts.stage === 'apply') {
    if (!opts.commit) log('  DRY RUN — add --commit to perform these writes.\n');
    await stageApply({ control, tenant, plan, intake, journal, opts });
    log('');
    if (opts.commit) {
      log('  ✓ provisioned. Run --stage=verify next, then --stage=handoff.');
      printHandoff(plan, mods);
    } else {
      log('  Nothing was written.');
    }
    return;
  }

  if (opts.stage === 'verify') {
    const problems = await stageVerify({ control, tenant, plan, mods });
    if (problems.length) {
      log(`\n  ✗ NOT CLEAN — ${problems.length} problem(s): ${problems.join('; ')}`);
      process.exitCode = 2;
    } else {
      log('\n  ✓ CLEAN — the workspace exists, the identity is complete, and none of the house\'s identity is in it.');
    }
    return;
  }

  if (opts.stage === 'handoff') {
    printHandoff(plan, mods);
    return;
  }

  throw new Error(`unknown --stage=${opts.stage} (template | selfcheck | plan | apply | verify | handoff)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error('\n  ✗ ' + (e && e.message ? e.message : e) + '\n'); process.exit(1); });
}
