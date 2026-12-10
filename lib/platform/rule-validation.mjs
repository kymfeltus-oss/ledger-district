// Validate and evaluate the allowlisted deterministic rule AST. No eval, generated SQL,
// network lookup, or implicit applicability inference is permitted here.
const OPS = new Set(['all', 'any', 'not', 'eq', 'gt', 'gte', 'lt', 'lte', 'exists', 'in']);
const ROUTES = new Set(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'SPECIALIST']);
const SECTORS = ['11', '21', '22', '23', '31-33', '42', '44-45', '48-49', '51', '52', '53', '54', '55', '56', '61', '62', '71', '72', '81', '92'];
const RESULTS = new Set(['green', 'yellow', 'red', 'unknown', 'not_applicable']);
const MISSING = Symbol('missing');
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validDate = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d(?:T.*)?$/.test(v) || !Number.isFinite(Date.parse(v))) return false;
  try { return new Date(v).toISOString().slice(0, 10) === v.slice(0, 10); } catch { return false; }
};

function pathParts(path) {
  if (typeof path !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/.test(path)) throw new TypeError('Invalid rule fact path.');
  const parts = path.split('.');
  if (parts.some((x) => ['__proto__', 'prototype', 'constructor'].includes(x))) throw new TypeError('Unsafe rule fact path.');
  return parts;
}
function fact(root, path) {
  let value = root;
  for (const part of pathParts(path)) {
    if (!obj(value) || !own(value, part)) return MISSING;
    value = value[part];
  }
  return value === undefined ? MISSING : value;
}
function scalar(v) { return v === null || ['string', 'number', 'boolean'].includes(typeof v) && (typeof v !== 'number' || Number.isFinite(v)); }

export function evaluateExpression(expression, facts) {
  if (!obj(expression) || Object.keys(expression).length !== 1) throw new TypeError('Rule expression must contain one allowlisted operator.');
  const [op, arg] = Object.entries(expression)[0];
  if (!OPS.has(op)) throw new TypeError('Unsupported rule operator.');
  if (op === 'all' || op === 'any') {
    if (!Array.isArray(arg) || arg.length === 0) throw new TypeError(`${op} requires a non-empty expression list.`);
    const values = arg.map((x) => evaluateExpression(x, facts));
    if (op === 'all') return values.includes(false) ? false : values.includes(null) ? null : true;
    return values.includes(true) ? true : values.includes(null) ? null : false;
  }
  if (op === 'not') {
    const value = evaluateExpression(arg, facts);
    return value === null ? null : !value;
  }
  if (op === 'exists') {
    const value = fact(facts, arg);
    return value === MISSING || value === null ? false : true;
  }
  if (!Array.isArray(arg) || arg.length !== 2) throw new TypeError(`${op} requires a fact path and one comparison value.`);
  const left = fact(facts, arg[0]);
  if (left === MISSING || left === null) return null;
  const right = arg[1];
  if (op === 'in') {
    if (!Array.isArray(right) || !right.every(scalar)) throw new TypeError('in requires a list of scalar values.');
    return right.includes(left);
  }
  if (!scalar(right)) throw new TypeError('Rule comparisons require scalar values.');
  if (op === 'eq') return left === right;
  if (!scalar(left) || typeof left !== typeof right || !['number', 'string'].includes(typeof left)) throw new TypeError('Ordered comparison types must match and be numeric or strings.');
  if (op === 'gt') return left > right;
  if (op === 'gte') return left >= right;
  if (op === 'lt') return left < right;
  if (op === 'lte') return left <= right;
  throw new TypeError('Unsupported rule operator.');
}

export function evaluateRule(rule, facts = {}) {
  if (!obj(rule) || !obj(facts)) throw new TypeError('A rule and facts object are required.');
  const applicable = evaluateExpression(rule.applicability, facts);
  if (applicable === false) return { result: 'not_applicable', applicable: false };
  if (applicable === null) return { result: 'unknown', applicable: null };
  const predicate = evaluateExpression(rule.predicate, facts);
  const key = predicate === null ? 'missing' : String(predicate);
  const result = rule.result_map?.[key];
  if (!RESULTS.has(result)) throw new TypeError('Rule result map is incomplete or invalid.');
  return { result, applicable: true, predicate };
}

function validateExpression(expr, errors, label) {
  try {
    if (!obj(expr) || Object.keys(expr).length !== 1) throw new TypeError('one allowlisted operator is required');
    const [op, arg] = Object.entries(expr)[0];
    if (!OPS.has(op)) throw new TypeError('operator is not allowlisted');
    if (op === 'all' || op === 'any') {
      if (!Array.isArray(arg) || !arg.length) throw new TypeError(`${op} requires a non-empty list`);
      arg.forEach((x, i) => validateExpression(x, errors, `${label}.${op}[${i}]`));
    } else if (op === 'not') validateExpression(arg, errors, `${label}.not`);
    else if (op === 'exists') pathParts(arg);
    else {
      if (!Array.isArray(arg) || arg.length !== 2) throw new TypeError(`${op} requires two arguments`);
      pathParts(arg[0]);
      if (op === 'in') {
        if (!Array.isArray(arg[1]) || !arg[1].length || !arg[1].every(scalar)) throw new TypeError('in requires scalar choices');
      } else if (!scalar(arg[1])) throw new TypeError('comparison literal must be scalar');
    }
  } catch (error) { errors.push(`${label}: ${error.message}`); }
}

function validateRule(rule, index, errors, today) {
  const label = `approved_rules[${index}]`;
  if (!obj(rule)) { errors.push(`${label} must be an object.`); return; }
  for (const key of ['id', 'check_id', 'version', 'authority', 'effective_from', 'applicability', 'predicate', 'evidence_requirements', 'result_map', 'base_weight', 'blocking_policy', 'task_templates', 'tests', 'approval']) {
    if (!own(rule, key)) errors.push(`${label}.${key} is required.`);
  }
  if (typeof rule.id !== 'string' || !/^[a-z][a-z0-9_]{2,79}$/.test(rule.id)) errors.push(`${label}.id is invalid.`);
  if (typeof rule.check_id !== 'string' || !/^[a-z][a-z0-9_]{1,79}$/.test(rule.check_id)) errors.push(`${label}.check_id must identify one diagnostic check.`);
  if (!(typeof rule.version === 'string' || Number.isInteger(rule.version)) || String(rule.version).toLowerCase().includes('draft')) errors.push(`${label}.version must identify a published version.`);
  if (!obj(rule.authority) || typeof rule.authority.type !== 'string' || !rule.authority.type.trim() || typeof rule.authority.reference !== 'string' || rule.authority.reference.trim().length < 8 || /pending|placeholder|tbd|todo/i.test(rule.authority.reference)) errors.push(`${label}.authority must cite an approved source or client policy.`);
  if (!validDate(rule.effective_from) || Date.parse(rule.effective_from) > Date.parse(today)) errors.push(`${label}.effective_from must be a valid date that is effective now.`);
  if (!Array.isArray(rule.evidence_requirements) || !rule.evidence_requirements.length || rule.evidence_requirements.some((x) => typeof x !== 'string' || !x.trim())) errors.push(`${label}.evidence_requirements must list required evidence.`);
  if (!Number.isFinite(rule.base_weight) || rule.base_weight <= 0) errors.push(`${label}.base_weight must be positive.`);
  if (typeof rule.blocking_policy !== 'string' || !rule.blocking_policy.trim() || /pending|placeholder|tbd|todo/i.test(rule.blocking_policy)) errors.push(`${label}.blocking_policy must be reviewed.`);
  if (!Array.isArray(rule.task_templates) || !rule.task_templates.length || rule.task_templates.some((x) => typeof x !== 'string' || !x.trim())) errors.push(`${label}.task_templates must be defined.`);
  const map = rule.result_map;
  if (!obj(map) || !['green', 'yellow', 'red'].includes(map.true) || !['green', 'yellow', 'red'].includes(map.false) || map.missing !== 'unknown') errors.push(`${label}.result_map must preserve unknown evidence and define both outcomes.`);
  validateExpression(rule.applicability, errors, `${label}.applicability`);
  validateExpression(rule.predicate, errors, `${label}.predicate`);
  if (!obj(rule.approval) || typeof rule.approval.approved_by !== 'string' || !rule.approval.approved_by.trim() || !validDate(rule.approval.approved_at) || Date.parse(rule.approval.approved_at) > Date.now()) errors.push(`${label}.approval must identify a dated approver.`);
  if (!Array.isArray(rule.tests) || rule.tests.length < 3) { errors.push(`${label}.tests must include at least three deterministic vectors.`); return; }
  if (!rule.tests.some((x) => x?.expected === 'unknown')) errors.push(`${label}.tests must include a missing-evidence vector.`);
  for (let i = 0; i < rule.tests.length; i++) {
    const vector = rule.tests[i];
    if (!obj(vector) || !obj(vector.facts) || !RESULTS.has(vector.expected)) { errors.push(`${label}.tests[${i}] is malformed.`); continue; }
    try {
      const actual = evaluateRule(rule, vector.facts).result;
      if (actual !== vector.expected) errors.push(`${label}.tests[${i}] expected ${vector.expected} but produced ${actual}.`);
    } catch (error) { errors.push(`${label}.tests[${i}]: ${error.message}`); }
  }
}

export function validateRulesRelease(rules, now = new Date()) {
  const errors = [];
  const today = now.toISOString().slice(0, 10);
  if (!obj(rules)) return { valid: false, problems: ['Rule release must be an object.'] };
  if (rules.status !== 'approved') errors.push('Release status must be approved.');
  if (typeof rules.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(rules.version)) errors.push('Release version must be a published semantic version.');
  if (typeof rules.approved_by !== 'string' || !rules.approved_by.trim()) errors.push('Release approver is required.');
  if (!validDate(rules.effective_from) || Date.parse(rules.effective_from) > Date.parse(today)) errors.push('Release effective date must be valid and current.');
  const arch = rules.architecture;
  if (!obj(arch) || arch.rules_first !== true || arch.ai_default !== false || arch.unrecognized_operator !== 'reject' || arch.missing_data !== 'unknown' || arch.default_access !== 'none' || arch.connected_default !== 'read_only') errors.push('Rules-first, AI-off, unknown-on-missing, least-access defaults are required.');
  const c = rules.classification;
  if (!obj(c) || c.naics_vintage !== 2022 || c.catalog_status !== 'validated' || !Array.isArray(c.specialist_review_sectors) || !['52', '55', '61', '92'].every((x) => c.specialist_review_sectors.includes(x))) errors.push('The current official NAICS catalog and specialist sectors must be reviewed.');
  const cat = c?.official_catalog, mappings = c?.exact_mappings;
  const census = (() => { try { return new URL(cat?.source_url).hostname === 'census.gov' || new URL(cat?.source_url).hostname.endsWith('.census.gov'); } catch { return false; } })();
  if (!obj(cat) || cat.vintage !== 2022 || !census || !Number.isInteger(cat.record_count) || cat.record_count < 1 || !/^[a-f0-9]{64}$/i.test(cat.sha256 || '') || !validDate(cat.validated_at) || typeof cat.validated_by !== 'string' || !cat.validated_by.trim() || !Array.isArray(cat.sector_groups) || [...cat.sector_groups].sort().join('|') !== [...SECTORS].sort().join('|')) errors.push('A checksummed, reviewer-validated complete 2022 Census NAICS catalog is required.');
  if (!obj(mappings) || Object.keys(mappings).length === 0 || Object.keys(mappings).length !== cat?.record_count) errors.push('Every six-digit NAICS record must have an exact reviewed mapping.');
  else for (const [code, value] of Object.entries(mappings)) if (!/^\d{6}$/.test(code) || !ROUTES.has(typeof value === 'string' ? value : value?.route)) errors.push(`NAICS mapping ${code} is invalid.`);
  const archetypes = c?.archetypes;
  if (!Array.isArray(archetypes) || [...new Set(archetypes.map((x) => x?.id))].sort().join('|') !== ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].join('|') || archetypes.some((x) => !Array.isArray(x.micro_profiles) || !x.micro_profiles.length || !Array.isArray(x.stress_check_keys) || !x.stress_check_keys.length)) errors.push('All six archetypes need validated micro-profiles and stress checks.');
  if (!Array.isArray(rules.complexity_tiers) || [...new Set(rules.complexity_tiers.map((x) => x?.id))].sort().join('|') !== 'T1|T2|T3') errors.push('All three commercial tiers must be defined independently of tax rules.');
  if (!Array.isArray(rules.flags) || rules.flags.length !== 4 || new Set(rules.flags.map((x) => x?.id)).size !== 4 || rules.flags.some((x) => !Array.isArray(x.detector_keys) || x.missing_evidence !== 'unknown')) errors.push('All four hybrid flags need evidence detectors and unknown handling.');
  if (!Array.isArray(rules.goal_tracks) || rules.goal_tracks.length !== 5 || new Set(rules.goal_tracks.map((x) => x?.id)).size !== 5) errors.push('All five readiness tracks must be defined.');
  const diag = rules.diagnostics;
  if (!obj(diag) || diag.proposed_min_coverage_percent < 80 || diag.proposed_min_coverage_percent > 100 || diag.unknown_applicability_blocks_affected_release !== true || diag.mandatory_blocker_overrides_score !== true || diag.result_factors?.green !== 1 || diag.result_factors?.yellow !== 0.5 || diag.result_factors?.red !== 0 || diag.result_factors?.unknown !== null) errors.push('Scoring, coverage and critical-blocker rules are incomplete.');
  const contract = rules.rule_contract;
  if (!obj(contract) || !Array.isArray(contract.allowed_operators) || contract.allowed_operators.some((x) => !OPS.has(x)) || !Array.isArray(contract.required) || !['id', 'check_id', 'version', 'authority', 'effective_from', 'applicability', 'predicate', 'evidence_requirements', 'result_map', 'base_weight', 'blocking_policy', 'task_templates', 'tests', 'approval'].every((x) => contract.required.includes(x))) errors.push('The executable rule contract is incomplete or contains unsupported operators.');
  if (!Array.isArray(rules.approved_rules) || !rules.approved_rules.length) errors.push('No approved executable rule set is present.');
  else {
    const expected = new Set([...(diag?.base_check_keys || []), ...(archetypes || []).flatMap((x) => x.stress_check_keys || []),
      ...(rules.goal_tracks || []).flatMap((x) => x.priority_check_keys || []), ...(rules.flags || []).flatMap((x) => x.candidate_controls || [])]);
    const covered = new Set();
    rules.approved_rules.forEach((rule, i) => {
      validateRule(rule, i, errors, today);
      if (typeof rule?.check_id === 'string') {
        if (!expected.has(rule.check_id)) errors.push(`approved_rules[${i}].check_id is not a configured diagnostic check.`);
        if (covered.has(rule.check_id)) errors.push(`Diagnostic check ${rule.check_id} has more than one active rule.`);
        covered.add(rule.check_id);
      }
    });
    for (const check of expected) if (!covered.has(check)) errors.push(`No approved rule covers diagnostic check ${check}.`);
  }
  const handoff = rules.handoff;
  if (!obj(handoff) || handoff.automatic_external_send !== false || handoff.distinct_actors !== true || handoff.same_evidence_revision !== true || !Array.isArray(handoff.key_fields) || !['tenant_id', 'entity_id', 'engagement_id', 'profile_revision', 'scope_revision', 'authorization_snapshot_hash', 'sync_snapshot_hash', 'rule_release_version', 'goal'].every((x) => handoff.key_fields.includes(x))) errors.push('Idempotent, scoped handoff and distinct close approval controls are required.');
  const gates = rules.legal_security_gates?.pre_live;
  if (!Array.isArray(gates) || !['tenant_isolation', 'mfa', 'vendor_review', 'wisp_if_applicable', 'encryption', 'restore_test', 'access_scope', 'audit_integrity'].every((x) => gates.includes(x))) errors.push('Pre-live legal and security gates are incomplete.');
  return { valid: errors.length === 0, problems: [...new Set(errors)] };
}
