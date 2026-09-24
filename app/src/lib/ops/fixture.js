/**
 * THE CONTROL PLANE — the preview fixture.
 *
 * ── THIS IS NOT DATA. IT IS A TEST CARD. ─────────────────────────────────
 * Nine invented businesses, chosen so that between them they exercise every
 * branch of `attention()` and every state the surfaces have to render: dark,
 * never-reported, at the ceiling, decaying, stalled, past due, carrier-
 * blocked, still in setup, and one that is simply fine. A fixture that is all
 * healthy tenants proves nothing; the states that are hard to draw are the
 * only reason to have one.
 *
 * It is reachable ONLY through `previewRequested()` in guard.svelte.js, which
 * is gated on `import.meta.env.DEV`. Vite compiles that to a literal `false`
 * in production, so this module is tree-shaken out of every deployed bundle.
 * Every screen that renders it also renders a standing banner saying the data
 * is not real — a console that can show invented numbers without saying so is
 * a console that can lie without a bug.
 *
 * The names are deliberately not real businesses, the phone numbers and
 * emails are not routable, and there is not one customer of a tenant anywhere
 * in here — which is also the invariant the live registry keeps (§2.2).
 */

const H = 3600000;
const D = 86400000;
const now = () => Date.now();

function t(id, code, name, tz, patch = {}) {
  return {
    tenantId: id,
    identity: {
      businessName: name,
      trade: 'window cleaning',
      ownerName: 'owner',
      timezone: tz,
      shortCode: code,
      createdAt: now() - 120 * D
    },
    placement: {
      mode: 'dedicated',
      projectId: `crewdocket-${code.toLowerCase()}`,
      dataPrefix: 'cwc',
      region: 'northamerica-northeast1',
      appOrigin: `https://${code.toLowerCase()}.crewdocket.example`
    },
    contacts: { ownerEmail: `owner@${code.toLowerCase()}.example`, ownerPhoneE164: '' },
    plan: { tier: 'founding', priceCents: 8900, currency: 'CAD', seats: 'unlimited', lockedPrice: true, term: 'monthly' },
    trial: { state: 'converted', extendedBy: [] },
    billing: { state: 'active', stripeCustomerId: 'cus_example', mrrCents: 8900, lifetimeCents: 8900 * 4, lastPaidAt: now() - 9 * D },
    provisioning: { checklist: {}, blockedOn: [] },
    report: { serviceAccountEmail: `report@${code.toLowerCase()}.iam.example`, contractVersion: 'TenantReport@1', lastReportAt: now() - 40 * 60000, misses: 0 },
    health: {
      lastWriteAt: now() - 2 * H,
      lastOwnerWriteAt: now() - 5 * H,
      lastWriteByRole: 'crew',
      docBytes: 210000, docPct: 20, docBytesPerWeek: 6000,
      jobsOpen: 14, jobsDone7d: 22, invoicesUnpaid: 6,
      arCents: 184000, arOver45Cents: 0, revenue90dCents: 2400000,
      clientsTotal: 180, seatsActive7d: 3,
      convosAnswered7d: 21, convosAnswered28d: 80,
      stagedSendOldestHours: 1,
      photosAttachedPct7d: 74, quotesSent7d: 5, quotesAccepted7d: 3,
      firstInvoiceAt: now() - 110 * D, secondPaidInvoiceAt: now() - 104 * D
    },
    usage: {
      smsOut30d: 240, smsIn30d: 190, smsBlocked30d: 0,
      aiCalls30d: 120, aiInputTokens30d: 400000, aiOutputTokens30d: 90000,
      aiCostMicros30d: 900000000, storageBytes: 1.2e9, fnInvocations30d: 21000,
      invoicesIssued30d: 58, activeClients30d: 96,
      // The BASE tenant is fully metered, so the preview's default row shows
      // what a trustworthy usage block looks like. Individual fixtures below
      // override it downward — a console that only ever renders 100% coverage
      // would never show the caption that matters.
      meterCoverage: 100
    },
    errors: { count24h: 2, topCode: '', topFingerprint: '', wipeGuardTrips7d: 0 },
    flags: { a2pState: 'approved', stripeState: 'live', smsEnabled: true, aiEnabled: true },
    ...patch
  };
}

function merge(base, patch) {
  const out = { ...base };
  for (const k of Object.keys(patch)) {
    out[k] = patch[k] && typeof patch[k] === 'object' && !Array.isArray(patch[k])
      ? { ...base[k], ...patch[k] }
      : patch[k];
  }
  return out;
}

export function previewTenants() {
  return [
    // Healthy. The control case — if this one ever sorts above a dark tenant
    // the sort is broken.
    t('t_a1b2c3d4e5', 'ACME', 'Acme Exterior', 'America/Toronto'),

    // DARK. Reported three days ago and stopped. Must sort first and must
    // never render as `ok` on the strength of numbers that are three days
    // old — see the absence rule.
    merge(t('t_f6g7h8i9j0', 'BLUE', 'Blue Ridge Window Co', 'America/Toronto'), {
      report: { lastReportAt: now() - 3.2 * D, misses: 74 },
      health: { docPct: 41, docBytes: 430000, convosAnswered7d: 12, convosAnswered28d: 52 }
    }),

    // NEVER REPORTED. Provisioned, emitter not deployed. A different fault
    // from "went dark" and it gets different words.
    merge(t('t_k1l2m3n4o5', 'NORT', 'Northbound Cleaning', 'America/Edmonton'), {
      identity: { createdAt: now() - 6 * D },
      report: { lastReportAt: null, misses: 0 },
      billing: { state: 'trialing' },
      trial: { state: 'active', endsAt: now() + 8 * D, extendedBy: [] },
      provisioning: { blockedOn: ['a2p campaign filing', 'stripe keys'] },
      health: { docPct: null, docBytes: null, seatsActive7d: null, convosAnswered7d: null },
      flags: { a2pState: 'pending' }
    }),

    // AT THE CEILING. The one that ends the business this afternoon.
    merge(t('t_p6q7r8s9t0', 'HARB', 'Harbourfront Services', 'America/Toronto'), {
      health: {
        docBytes: 1006632, docPct: 96, docBytesPerWeek: 38000,
        clientsTotal: 1480, seatsActive7d: 6
      },
      errors: { count24h: 61, topCode: 'FIRESTORE_DOC_TOO_LARGE' }
    }),

    // CONVERSATION DECAY — the doctrine's primary churn signal, four to eight
    // weeks ahead of the cancellation.
    merge(t('t_u1v2w3x4y5', 'CEDR', 'Cedar & Sons', 'America/Toronto'), {
      health: {
        convosAnswered7d: 6, convosAnswered28d: 56,
        lastOwnerWriteAt: now() - 22 * D, docPct: 33
      }
    }),

    // COVENANT STALL — a staged send nobody has pressed for two days. The
    // specific way this product fails its own thesis.
    merge(t('t_z6a7b8c9d0', 'LAKE', 'Lakeside Glass', 'America/Vancouver'), {
      health: { stagedSendOldestHours: 51, docPct: 28 }
    }),

    // PAST DUE — and read, export and the STOP path all still work, which is
    // the sentence printed on the billing screen.
    merge(t('t_e1f2g3h4i5', 'RIDG', 'Ridgeway Maintenance', 'America/Toronto'), {
      billing: { state: 'past_due', pastDueSince: now() - 9 * D, lastPaidAt: now() - 39 * D },
      health: { docPct: 52, arOver45Cents: 214000 }
    }),

    // CARRIER-BLOCKED — sends silently filtered; the tenant thinks the
    // product is broken and is not telling anyone.
    merge(t('t_j6k7l8m9n0', 'SUMM', 'Summit Shine', 'America/Winnipeg'), {
      identity: { createdAt: now() - 24 * D },
      flags: { a2pState: 'pending' },
      usage: {
        smsBlocked30d: 312, aiCostMicros30d: 4900000000,
        // HALF-METERED, and the row must say so. Two of this tenant's cost
        // lines are not counted at all, so the AI figure beside it is not the
        // bill — it is the part of the bill somebody instrumented. A console
        // that renders this as a total is how a business finds out its margin
        // is negative a year late.
        aiCalls30d: null, aiInputTokens30d: null, storageBytes: null,
        meterCoverage: 45
      },
      health: { docPct: 12, secondPaidInvoiceAt: null }
    }),

    // WIPE GUARD — the highest-signal event in the system.
    merge(t('t_o1p2q3r4s5', 'PINE', 'Pine Hollow Exteriors', 'America/Toronto'), {
      errors: { count24h: 8, wipeGuardTrips7d: 1, topCode: 'ARRAY_LOSS_REFUSED' },
      health: { docPct: 64 }
    })
  ];
}

export function previewLog() {
  return [
    { id: 'l1', at: now() - 40 * 60000, action: 'support.request', actor: 'sam@crewdocket.example',
      tenantId: 't_u1v2w3x4y5', tenantName: 'Cedar & Sons',
      summary: 'requested read:diagnostics for 2h — "invoice totals look wrong on their dashboard"' },
    { id: 'l2', at: now() - 5 * H, action: 'trial.extend', actor: 'sam@crewdocket.example',
      tenantId: 't_k1l2m3n4o5', tenantName: 'Northbound Cleaning',
      summary: 'extended trial by 7 days — "a2p campaign still in the carrier queue"' },
    { id: 'l3', at: now() - 2 * D, action: 'tenant.provision', actor: 'sam@crewdocket.example',
      tenantId: 't_k1l2m3n4o5', tenantName: 'Northbound Cleaning',
      summary: 'provisioned · dedicated · northamerica-northeast1' },
    { id: 'l4', at: now() - 4 * D, action: 'export.trigger', actor: 'sam@crewdocket.example',
      tenantId: 't_e1f2g3h4i5', tenantName: 'Ridgeway Maintenance',
      summary: 'export job triggered — archive delivered to the owner, not to the console' },
    { id: 'l5', at: now() - 6 * D, action: 'support.close', actor: 'system',
      tenantId: 't_p6q7r8s9t0', tenantName: 'Harbourfront Services',
      summary: 'grant expired · read:records · 41 documents read, 0 written' }
  ];
}

export function previewGrants() {
  return [
    { id: 'g1', tenantId: 't_p6q7r8s9t0', tenantName: 'Harbourfront Services',
      scope: 'read:diagnostics', readOnly: true, state: 'open',
      reason: 'document is at 96% — checking what the import brought in',
      grantedBy: 'owner', grantedAt: now() - 22 * 60000, expiresAt: now() + 98 * 60000,
      reads: 12, writes: 0 }
  ];
}

export function previewRequests() {
  return [
    { id: 'r1', tenantId: 't_u1v2w3x4y5', tenantName: 'Cedar & Sons',
      scope: 'read:diagnostics', requestedHours: 2, state: 'waiting',
      reason: 'invoice totals look wrong on their dashboard',
      requestedAt: now() - 40 * 60000 }
  ];
}
