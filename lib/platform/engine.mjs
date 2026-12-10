// Deterministic classification, diagnostic and handoff engine (ported from the implementation
// package engine.mjs). Rules-first, AI off: no model calls and no automatic legal determination.
import { createHash } from 'node:crypto';
import { draftRules } from './rules.mjs';
import { validateRulesRelease } from './rule-validation.mjs';

export const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export function text(v, max = 160) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) fail('Required text is missing or too long.');
  return v.trim();
}
export function one(v, choices) { if (!choices.includes(v)) fail('Invalid selection.'); return v; }

export const sectors = { '11': 'Agriculture, Forestry, Fishing and Hunting', '21': 'Mining, Quarrying, and Oil and Gas Extraction', '22': 'Utilities', '23': 'Construction', '31-33': 'Manufacturing', '42': 'Wholesale Trade', '44-45': 'Retail Trade', '48-49': 'Transportation and Warehousing', '51': 'Information', '52': 'Finance and Insurance', '53': 'Real Estate and Rental and Leasing', '54': 'Professional, Scientific, and Technical Services', '55': 'Management of Companies and Enterprises', '56': 'Administrative and Support and Waste Management and Remediation Services', '61': 'Educational Services', '62': 'Health Care and Social Assistance', '71': 'Arts, Entertainment, and Recreation', '72': 'Accommodation and Food Services', '81': 'Other Services (except Public Administration)', '92': 'Public Administration' };
export const services = ['Monthly Accounting', 'Historical Cleanup', 'Reconciliations', 'ASC 606 Revenue Accounting', 'ASC 842 Lease Accounting', 'Fractional Controller', 'Fractional CFO', 'M&A Readiness', 'Debt Covenants', 'Systems Integration', 'Compliance360', 'Payroll Compliance'];
export const sources = ['Workday Financial Management', 'Workday HCM / Payroll', 'Oracle NetSuite', 'SAP', 'Oracle Fusion', 'Dynamics', 'Sage Intacct', 'QuickBooks', 'Xero', 'Bank', 'Payroll', 'Payment Processor', 'Manual Evidence'];
export const softwareModules = [
  { id: 'automated_accounting', name: 'Ledger Automated Accounting', category: 'Accounting', status: 'not_available', description: 'Automated ledger processing is not enabled for client data.' },
  { id: 'automated_reconciliation', name: 'Automated Reconciliation', category: 'Accounting', status: 'in_validation', description: 'Reconciliation controls are in test; source integrations are not connected.' },
  { id: 'compliance360', name: 'Compliance360', category: 'Compliance', status: 'limited_preview', description: 'Evidence review and obligation tracking only; rules remain draft and do not certify compliance.' },
  { id: 'payroll_compliance', name: 'Payroll Compliance', category: 'Compliance', status: 'not_available', description: 'No payroll provider or employee data is connected.' },
  { id: 'financial_intelligence', name: 'Financial Intelligence', category: 'Planning', status: 'not_available', description: 'Forecasting and profitability modules require validated source data and approved methods.' },
  { id: 'treasury_covenants', name: 'Treasury & Debt Covenants', category: 'Corporate finance', status: 'not_available', description: 'Covenant monitoring requires an executed agreement and approved calculation definitions.' },
  { id: 'ma_workspace', name: 'M&A Readiness Workspace', category: 'Corporate finance', status: 'not_available', description: 'Confidential transaction data rooms are not enabled.' },
  { id: 'financial_integration', name: 'Universal Financial Integration', category: 'Integration', status: 'not_available', description: 'No live Workday, NetSuite, bank, payroll, or payment-provider connectors are enabled.' },
  { id: 'ai_assistance', name: 'Optional AI Assistance', category: 'Assistive', status: 'disabled', description: 'AI is off by default and no AI provider is connected.' },
  { id: 'partner_workspace', name: 'Partner Licensing & White Label', category: 'Enterprise', status: 'planned', description: 'Partner workspaces are planned and are not available for purchase.' },
];
export const grantCategories = ['GL', 'Bank', 'Billing', 'Payroll summary', 'Fixed assets', 'Contracts', 'Tax summary'];
export const baseChecks = Object.freeze([...draftRules.diagnostics.base_check_keys]);
export const critical = new Set(['entity_separation', 'restricted_funds_review', 'phi_isolation', 'specialist_classification', 'sod', 'audit_evidence']);
export const campaignTemplates = {
  ma: 'Preparing for an acquisition, sale, or capital raise? Ledger District offers a free financial readiness assessment to identify accounting gaps before diligence.',
  integration: 'Planning an ERP migration? Assess your financial close, reconciliation, and source-data readiness before cutover.',
  revenue: 'Uncertain whether revenue, clearing balances and contract schedules reconcile? Identify potential gaps with the Ledger District free readiness assessment.',
  close: 'Get a clearer view of monthly close and accounting control readiness with the Ledger District free assessment.',
};

export function campaignLink(source, campaign) {
  const u = new URL('https://www.ledgerdistrict.com/readiness-check');
  u.searchParams.set('utm_source', text(source, 60));
  u.searchParams.set('utm_medium', 'outreach');
  u.searchParams.set('utm_campaign', text(campaign, 80));
  return u.toString();
}

export function tier(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) fail('Invalid revenue.');
  return v < 5e6 ? 'T1' : v <= 32e6 ? 'T2' : 'T3';
}

export function rulesApproved(rules) {
  return validateRulesRelease(rules).valid;
}

export function createEngine(rules = draftRules) {
  const release = createHash('sha256').update(JSON.stringify(rules)).digest('hex');
  const approved = rulesApproved(rules);
  const archetypes = rules.classification.archetypes;
  const flags = rules.flags;
  const goals = rules.goal_tracks.map((x) => x.id);

  function classify(code, model) {
    if (!/^\d{6}$/.test(code)) fail('Enter six digits.');
    const exact = approved ? rules.classification.exact_mappings?.[code] : undefined;
    if (exact !== undefined) {
      const route = typeof exact === 'string' ? exact : exact?.route;
      if (!['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'SPECIALIST'].includes(route)) return 'SPECIALIST';
      return route === model ? route : 'SPECIALIST';
    }
    const s = code.slice(0, 2);
    if (['52', '55', '61', '92'].includes(s)) return 'SPECIALIST';
    if (s === '54') return model === 'A2' || model === 'A4' ? model : 'SPECIALIST';
    const a = archetypes.find((x) => x.candidate_sector_prefixes.includes(s));
    return a?.id === model ? model : 'SPECIALIST';
  }

  function profile(p) {
    if (!p || typeof p !== 'object') fail('Profile required.');
    const code = text(p.naics, 6), model = one(p.model, [...archetypes.map((a) => a.id), 'SPECIALIST']), route = classify(code, model);
    const micro = route === 'SPECIALIST' ? 'specialist_review' : one(p.micro, archetypes.find((a) => a.id === route).micro_profiles);
    const declared = {};
    for (const f of flags) declared[f.id] = one(p.flags?.[f.id], ['yes', 'no', 'unsure']);
    const selected = [...new Set(Array.isArray(p.services) ? p.services : [])];
    if (!selected.length || selected.some((x) => !services.includes(x))) fail('Select supported services.');
    const yearEnd = text(p.yearEnd, 10);
    if (!/^\d{2}-\d{2}$/.test(yearEnd) || !Number.isFinite(Date.parse('2000-' + yearEnd + 'T00:00:00Z')) ||
        new Date('2000-' + yearEnd + 'T00:00:00Z').toISOString().slice(5, 10) !== yearEnd) fail('Enter a valid fiscal year end MM-DD.');
    return {
      naics: code, model, route, micro, tier: tier(p.revenue), revenue: p.revenue, yearEnd,
      entityType: one(p.entityType, ['LLC', 'S-Corp', 'C-Corp', 'Partnership', 'Nonprofit', 'Other']),
      basis: one(p.basis, ['US_GAAP', 'Cash', 'Tax', 'Other / unsure']), goal: one(p.goal, goals), flags: declared, services: selected,
      sourceChoices: [...new Set((Array.isArray(p.sources) ? p.sources : []).map((s) => one(s, sources)))],
      ai: false, classificationStatus: 'candidate_only', rulesRelease: release,
    };
  }

  function checks(p) {
    const a = archetypes.find((x) => x.id === p.route);
    const g = rules.goal_tracks.find((x) => x.id === p.goal);
    return [...new Set([...baseChecks, ...(a?.stress_check_keys || ['specialist_classification']), ...g.priority_check_keys,
      ...flags.filter((f) => p.flags[f.id] !== 'no').flatMap((f) => f.candidate_controls)])];
  }

  function diagnostic(p, findings = {}) {
    const g = rules.goal_tracks.find((x) => x.id === p.goal);
    const rows = checks(p).map((id) => {
      const f = findings[id] || { result: 'unknown' };
      const weight = (g.priority_check_keys.includes(id) ? 2 : 1) * (p.tier === 'T1' ? 1 : p.tier === 'T2' ? 1.25 : 1.5);
      return { id, weight, result: f.result, critical: critical.has(id), evidence: f.evidence || null, applicability: f.applicability || null };
    });
    const applicable = rows.filter((x) => x.result !== 'not_applicable');
    const tested = applicable.filter((x) => ['green', 'yellow', 'red'].includes(x.result));
    const total = applicable.reduce((s, x) => s + x.weight, 0), tw = tested.reduce((s, x) => s + x.weight, 0);
    const score = tw ? Math.round(100 * tested.reduce((s, x) => s + x.weight * ({ green: 1, yellow: 0.5, red: 0 }[x.result]), 0) / tw * 100) / 100 : null;
    const coverage = total ? Math.round(tw / total * 10000) / 100 : 0;
    const blockers = rows.filter((x) => x.critical && ['unknown', 'red', 'yellow'].includes(x.result)).map((x) => x.id);
    return { score, coverage, blockers, releaseEligible: coverage >= 80 && !blockers.length, rows, version: release };
  }

  function handoff(p, diag, flagsObserved = {}) {
    const discrepancies = flags.filter((f) => flagsObserved[f.id] && p.flags[f.id] !== 'unsure' && p.flags[f.id] !== flagsObserved[f.id])
      .map((f) => ({ flag: f.id, declared: p.flags[f.id], observed: flagsObserved[f.id] }));
    const order = { red: 0, yellow: 1, unknown: 2 };
    return {
      header: { archetype: p.route, micro: p.micro, tier: p.tier, goal: p.goal, score: diag.score, coverage: diag.coverage },
      A: { kickoff: ['Keep business and owner transactions separate.', 'Do not make unsupported retroactive edits.', 'Provide evidence through approved secure channels only.'],
        accessRequests: p.sourceChoices.map((s) => `Request scoped read-only access to ${s}; never request passwords.`), discrepancies },
      B: diag.rows.filter((x) => ['red', 'yellow', 'unknown'].includes(x.result))
        .sort((a, b) => Number(b.critical) - Number(a.critical) || order[a.result] - order[b.result])
        .map((x) => ({ key: x.id, priority: x.result, critical: x.critical, acceptance: 'Reviewer verifies source evidence and closes the identified gap.', scope: 'review_required' })),
      C: [{ days: '1–3', task: 'Verify period, permissions and source evidence' }, { days: '4–7', task: 'Reconcile cash, clearing accounts and subledgers' },
        { days: '8–10', task: 'Prepare applicable accruals and industry schedules: ' + p.route }, { days: '11–12', task: 'Resolve exceptions; preparer → reviewer → approver; lock only after all gates pass' }],
      releaseEligible: diag.releaseEligible,
    };
  }

  return { rules, release, approved, ruleValidation: validateRulesRelease(rules), archetypes, flags, goals, classify, profile, checks, diagnostic, handoff };
}
