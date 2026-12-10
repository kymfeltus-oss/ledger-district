// Ledger District Command Center (client, owner and professional workspaces).
// Adapted from the implementation package UI for invitation sign-in, mandatory MFA and
// server-enforced roles. Every decision is enforced again by the server and database.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const view = $('view'), nav = $('nav'), notice = $('notice');
  let S = null, page = 'Overview', eid = '', step = 0, draft = null, noticeTimer, authStage = 'login', setup = null, lastInvite = null, pendingRetry = null;
  let invite = (location.hash.match(/^#invite=([A-Za-z0-9_-]{43})$/) || [])[1] || null;
  if (invite) history.replaceState(null, '', location.pathname);

  const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pretty = (x) => String(x ?? '').replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const pill = (x) => `<span class="pill ${['green', 'reviewed_complete', 'active', 'locked', 'done', 'accepted', 'signed_verified'].includes(x) ? 'green' : x === 'red' ? 'red' : ['yellow', 'pending', 'proposed', 'blocked', 'unknown', 'draft', 'invited', 'open'].includes(x) ? 'yellow' : ''}">${esc(pretty(x))}</span>`;
  const role = () => S.role;
  const staff = () => ['owner', 'preparer', 'reviewer', 'approver'].includes(role());
  const current = () => S.engagements.find((e) => e.id === eid);
  const card = (t, b) => `<section class="card"><h2>${esc(t)}</h2>${b}</section>`;
  const button = (label, cmd, other = '') => `<button type="button" data-command="${esc(cmd)}" ${other}>${esc(label)}</button>`;
  const table = (heads, rows) => rows.length ? `<div class="tablewrap"><table><thead><tr>${heads.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p>No records available.</p>';
  const opts = (arr, v) => arr.map((x) => { const [value, label] = Array.isArray(x) ? x : [x, pretty(x)]; return `<option value="${esc(value)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`; }).join('');
  const select = (name, label, arr, v) => `<label>${esc(label)}<select name="${name}" required>${opts(arr, v)}</select></label>`;
  const input = (name, label, type = 'text', v = '', extra = '') => `<label>${esc(label)}<input name="${name}" type="${type}" value="${esc(v)}" required ${extra}></label>`;
  const hidden = (name, v) => `<input type="hidden" name="${name}" value="${esc(v)}">`;
  const form = (op, content, label = 'Save') => `<form data-op="${op}">${content}<button type="submit">${esc(label)}</button></form>`;
  const choices = (name, items, selected = []) => items.map((x) => `<label class="check"><input type="checkbox" name="${name}" value="${esc(x)}" ${selected.includes(x) ? 'checked' : ''}>${esc(pretty(x))}</label>`).join('');
  const note = (t) => `<p class="note">${esc(t)}</p>`;
  const codeInput = (name = 'code') => `<label>Authenticator code<input name="${name}" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>`;
  const score = (d) => d?.preliminary ? 'Preliminary' : d?.score == null ? 'Not scored' : esc(d.score) + '%';
  function toast(t) { notice.textContent = t; notice.hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { notice.hidden = true; }, 6500); }

  async function api(path, body) {
    const r = await fetch('/api/platform/' + path, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Request failed.'), { status: r.status, reverify: Boolean(j.reverify) });
    return j;
  }
  async function reload() {
    try { S = await api('state'); } catch (e) { S = null; if (e.status === 401) return renderAuth(); throw e; }
    if (!S.engagements.some((e) => e.id === eid)) eid = S.engagements[0]?.id || '';
    render();
  }
  async function act(op, p = {}) {
    try {
      const r = await api('action', { op, id: eid, ...p });
      if (op === 'engagement.create') eid = r.id;
      if (op === 'member.invite') lastInvite = { name: p.name, url: r.inviteUrl, hours: r.expiresHours };
      await reload(); toast('Saved.'); return r;
    } catch (e) {
      if (e.reverify) { pendingRetry = () => act(op, p); renderReverify(); return null; }
      if (e.status === 401) return renderAuth();
      throw e;
    }
  }

  // ---------- sign-in, invitation and MFA ----------
  function renderAuth() {
    nav.hidden = true; $('identity').innerHTML = '';
    let html;
    if (invite && authStage === 'login') authStage = 'invite';
    if (authStage === 'invite') html = card('Accept your invitation', `<p>Create a password of at least 12 characters. You will then add Ledger District to an authenticator app.</p><form id="auth" data-stage="invite">${input('password', 'New password', 'password', '', 'minlength="12" maxlength="256" autocomplete="new-password"')}${input('confirm', 'Confirm password', 'password', '', 'minlength="12" maxlength="256" autocomplete="new-password"')}<button type="submit">Continue</button></form>`);
    else if (authStage === 'enroll') html = card('Set up your authenticator', `<p>In your authenticator app, add an account using this setup key (time-based, 6 digits):</p><p class="secret"><code>${esc(setup.secret.match(/.{1,4}/g).join(' '))}</code></p><details><summary>Setup link for compatible apps</summary><p><code>${esc(setup.otpauth)}</code></p></details>${note('Keep this key private. It is shown only now; Ledger District staff will never ask for it.')}<form id="auth" data-stage="enroll">${codeInput()}<button type="submit">Activate access</button></form>`);
    else if (authStage === 'mfa') html = card('Verify it is you', `<p>Enter the 6-digit code from your authenticator app.</p><form id="auth" data-stage="mfa">${codeInput()}<button type="submit">Verify</button></form>`);
    else html = card('Sign in', `<form id="auth" data-stage="login"><label>Email<input name="email" type="email" autocomplete="username" required maxlength="254"></label>${input('password', 'Password', 'password', '', 'autocomplete="current-password" maxlength="256"')}<button type="submit">Continue</button></form>${note('Access is by invitation only. Contact Ledger District at 945-418-7325 if you need help signing in.')}`);
    view.innerHTML = `<div class="auth">${html}</div>`;
    view.querySelector('input')?.focus();
  }
  function renderReverify() {
    const box = document.createElement('div');
    box.className = 'overlay';
    box.innerHTML = `<div class="card" role="dialog" aria-modal="true" aria-labelledby="rv-title"><h2 id="rv-title">Confirm with your authenticator</h2><p>This action requires a recent verification.</p><form id="reverify">${codeInput()}<div class="row"><button type="submit">Confirm</button>${button('Cancel', 'reverify.cancel', 'class="secondary"')}</div></form></div>`;
    document.body.append(box);
    box.querySelector('input').focus();
  }

  function title(t, sub) { return `<div class="eyebrow">${esc(pretty(role()))} workspace</div><h1>${esc(t)}</h1><p>${esc(sub)}</p>`; }
  function context() { return S.engagements.length ? `<div class="card"><label>Engagement<select id="engagement">${opts(S.engagements.map((e) => [e.id, e.name]), eid)}</select></label></div>` : note('No assigned engagements yet. Ledger District will assign your engagement after review.'); }
  const tenantName = (id) => S.tenants.find((t) => t.id === id)?.name || '—';

  function render() {
    if (!S) return;
    document.querySelector('.overlay')?.remove();
    const pages = role() === 'owner' ? ['Overview', 'Marketplace', 'Work queue', 'Team & clients', 'Marketing', 'Registration', 'Engagement', 'Compliance360', 'Texas Comptroller', 'Close Control', 'Audit']
      : role() === 'client' ? ['Overview', 'Marketplace', 'Registration', 'Services & Access', 'Compliance360', 'Texas Comptroller', 'Close Control']
        : ['Overview', 'Marketplace', 'Work queue', 'Engagement', 'Compliance360', 'Texas Comptroller', 'Close Control'];
    if (!pages.includes(page)) page = 'Overview';
    $('identity').innerHTML = `<span>${esc(S.actor.name)} · ${esc(pretty(role()))}</span>${button('Sign out', 'logout', 'class="secondary"')}`;
    nav.hidden = false;
    nav.innerHTML = pages.map((p) => button(p, 'page:' + p, `class="${p === page ? 'active' : ''}"`)).join('');
    const e = current();
    let html = S.rules.approved ? '' : role() === 'client' ? note('Readiness results are preliminary until Ledger District completes professional review.') : note(`Financial rules ${S.rules.version} are a draft pending professional approval: client readiness scores are withheld and close periods cannot be opened. Release ${S.rules.release.slice(0, 12)}.`);
    if (page === 'Overview') {
      html = title('Command Center', role() === 'client' ? 'Your engagement status, requests and compliance calendar.' : 'Financial operations, compliance and engagement delivery.') + html;
      if (role() === 'owner') {
        html += `<div class="grid">${[['Engagements', S.engagements.length], ['Active clients', S.engagements.filter((x) => x.status === 'active').length], ['Open tasks', S.tasks.length], ['Open leads', S.leads.filter((l) => !['won', 'lost', 'suppressed'].includes(l.stage)).length], ['Open obligations', S.engagements.flatMap((x) => x.obligations).filter((o) => o.state === 'open').length]].map(([n, v]) => `<div class="card"><div class="small">${n}</div><div class="metric">${v}</div></div>`).join('')}</div>`;
        html += card('New engagement', S.tenants.length ? form('engagement.create', input('name', 'Engagement name', 'text', '', 'maxlength="160"') + select('tenantId', 'Client organization', S.tenants.map((t) => [t.id, t.name])), 'Create engagement') : note('Create a client organization in Team & clients first.'));
        html += card('Owner notifications', note('Queued for your review inside the Command Center. Nothing here is emailed or sent automatically.') + table(['Received', 'Subject', 'Detail', 'Action'], S.outbox.map((o) => [esc(o.created.slice(0, 16)), esc(o.subject), esc(o.body), button('Mark reviewed', 'outbox:' + o.id, 'class="secondary"')])));
      }
      html += card('Engagement portfolio', table(['Engagement', 'Organization', 'Status', 'Readiness', 'Evidence coverage'], S.engagements.map((x) => [esc(x.name), esc(tenantName(x.tenantId)), pill(x.status), score(x.diagnostic), x.diagnostic?.coverage == null ? '—' : esc(x.diagnostic.coverage) + '%'])));
      if (e) html += context() + card('Client summary', `<div class="grid"><div><div class="small">Classification</div><div class="metric">${esc(e.profile?.route || '—')}</div></div><div><div class="small">Readiness</div><div class="metric">${score(e.diagnostic)}</div></div><div><div class="small">Open requests</div><div class="metric">${e.requests.filter((r) => r.state !== 'done').length}</div></div></div>${note('Financial balances require authorized source data. No fabricated financial metrics are displayed.')}`);
    } else if (page === 'Work queue') {
      html = title('Work queue', 'Tasks created automatically from registrations, diagnostic findings, flag discrepancies and obligations.') + html;
      html += card('Open tasks', table(['Due', 'Engagement', 'Task', 'Role', 'Action'], S.tasks.filter((t) => role() === 'owner' || t.role === role() || t.role === 'reviewer').map((t) => [pill(t.due < new Date().toISOString().slice(0, 10) ? 'red' : 'open') + ' ' + esc(t.due), esc(S.engagements.find((x) => x.id === t.engagement_id)?.name || '—'), esc(t.title), esc(pretty(t.role)), button('Mark done', 'task:' + t.id, 'class="secondary"')])));
    } else if (page === 'Team & clients') html = title('Team & clients', 'Client organizations, named staff and client members, and invitations.') + html + team();
    else if (page === 'Marketing') html = title('Marketing & pipeline', 'Prepare targeted campaigns; record actual outreach and conversions. No messages are sent automatically and no advertising is purchased.') + html + marketing();
    else if (page === 'Marketplace') html = title('À la carte marketplace', 'Request a service scope or register interest in a software module. Requests do not create purchases, authorize access, or trigger a payment.') + html + marketplace(e);
    else if (page === 'Audit') html = title('Activity history', 'Hash-chained, append-only record of every sign-in and change.') + html + card('Last 100 events', table(['Time', 'Actor', 'Action', 'Target', 'Hash'], S.events.map((x) => [esc(x.at.slice(0, 19)), esc(S.members.find((m) => m.id === x.actor)?.name || x.actor || 'system'), esc(x.type), esc(x.target), `<code>${esc(x.hash.slice(0, 16))}…</code>`])));
    else {
      html = title(page, 'Engagement-specific financial operations.') + html + context();
      if (e) {
        if (page === 'Registration') html += registration(e);
        if (page === 'Engagement') html += engagement(e);
        if (page === 'Services & Access') html += access(e);
        if (page === 'Compliance360') html += compliance(e);
        if (page === 'Texas Comptroller') html += texas(e);
        if (page === 'Close Control') html += close(e);
      }
    }
    view.innerHTML = html;
    if ($('model')) updateMicro();
  }

  function team() {
    let html = '';
    if (lastInvite) html += card('Invitation link (shown once)', `<p>Share this link directly with ${esc(lastInvite.name)}. It expires in ${esc(lastInvite.hours)} hours and can be used once.</p><p><code>${esc(lastInvite.url)}</code></p>${button('Copy link', 'copy-invite')}${note('Ledger District does not email invitations automatically.')}`);
    html += card('Client organizations', form('tenant.create', input('name', 'Organization legal name', 'text', '', 'maxlength="160"'), 'Add organization') + table(['Organization'], S.tenants.map((t) => [esc(t.name)])));
    html += card('Invite a member', form('member.invite', input('name', 'Full name', 'text', '', 'maxlength="120"') + input('email', 'Email', 'email', '', 'maxlength="254"') + select('role', 'Role', ['client', 'preparer', 'reviewer', 'approver']) + `<label>Client organization (clients only)<select name="tenantId"><option value="">—</option>${opts(S.tenants.map((t) => [t.id, t.name]))}</select></label>`, 'Create invitation'));
    html += card('Members', table(['Name', 'Email', 'Role', 'Organization', 'Status', 'Action'], S.members.map((m) => [esc(m.name), esc(m.email), esc(pretty(m.role)), esc(m.tenant_id ? tenantName(m.tenant_id) : 'Ledger District'), pill(m.status), m.status !== 'disabled' && m.id !== S.actor.id ? button('Disable access', 'disable:' + m.id, 'class="secondary"') : '—'])));
    return html;
  }

  function marketing() {
    let html = `<div class="grid">${['new', 'contacted', 'qualified', 'proposal', 'won'].map((x) => `<div class="card"><div class="small">${pretty(x)}</div><div class="metric">${S.leads.filter((l) => l.stage === x).length}</div></div>`).join('')}</div>`;
    html += card('Campaign builder', form('campaign.create', input('name', 'Campaign name', 'text', '', 'maxlength="80"') + select('kind', 'Campaign focus', Object.keys(S.catalog.templates)) + input('source', 'Channel (e.g. linkedin, referral)', 'text', '', 'maxlength="60"'), 'Create campaign') + S.campaigns.map((c) => `<article class="card"><h3>${esc(c.name)}</h3><p>${esc(c.copy)}</p><p><code>${esc(c.link)}</code></p>${button('Copy campaign message', 'copy:' + c.id)}</article>`).join(''));
    html += card('Add lead', form('lead.add', input('company', 'Company', 'text', '', 'maxlength="160"') + input('email', 'Work email', 'email') + input('source', 'Acquisition source', 'text', '', 'maxlength="160"') + select('permission', 'Outreach permission', ['not_reviewed', 'consent_recorded', 'business_outreach_reviewed']) + `<label>Campaign<select name="campaignId"><option value="">—</option>${opts(S.campaigns.map((c) => [c.id, c.name]))}</select></label>`, 'Record lead'));
    html += card('Pipeline', table(['Company', 'Email', 'Source', 'Stage', 'Action'], S.leads.map((l) => [esc(l.company), esc(l.email), esc(l.source), pill(l.stage), l.stage === 'suppressed' ? 'Suppressed' : form('lead.stage', hidden('id', l.id) + select('stage', 'Stage', ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'], l.stage), 'Update') + button('Suppress', 'suppress:' + l.id, 'class="secondary"')])) + button('Export pipeline CSV', 'export'));
    return html;
  }

  function marketplace(e) {
    const modules = S.catalog.softwareModules || [];
    const cards = modules.map((m) => `<article class="card"><div class="row"><h3>${esc(m.name)}</h3>${pill(m.status)}</div><p class="small">${esc(m.category)}</p><p>${esc(m.description)}</p>${role() === 'client' && e?.status === 'active' ? button('Request availability', 'product:' + m.id, 'class="secondary"') : ''}</article>`).join('');
    const services = S.catalog.services.map((x) => `<li>${esc(x)}</li>`).join('');
    return card('Professional services', `<p>Services are scoped individually under a signed engagement. Existing website pricing remains authoritative.</p><ul>${services}</ul>`) + card('Software modules', cards || '<p>No modules listed.</p>') + note('Software shown here is not for purchase. A request is recorded for owner review only; it does not create an order, charge, subscription, provider connection, or financial-data authorization.');
  }

  function registration(e) {
    if (e.status === 'active') return card('Registration complete', `<p>Approved engagement is active.</p>${e.profile ? `<pre>${esc(JSON.stringify(e.profile, null, 2))}</pre>` : ''}`);
    if (!draft || draft.id !== e.id) {
      draft = { id: e.id, profile: e.profile ? structuredClone(e.profile) : { naics: '', model: 'A1', micro: 'discrete_process_manufacturing', revenue: 0, yearEnd: '12-31', entityType: 'LLC', basis: 'US_GAAP', goal: 'steady_state', flags: Object.fromEntries(S.catalog.flags.map((f) => [f.id, 'unsure'])), services: [], sources: [] } };
      draft.profile.sources = draft.profile.sourceChoices || draft.profile.sources || [];
      step = 0;
    }
    const p = draft.profile;
    const headings = ['Account & identity', 'Business profile', 'Solutions & goal', 'Source systems', 'Granular access', 'Security & privacy', 'Review & agreements', 'Submit for review'];
    let b = '';
    if (step === 0) b = `<p>Signed in as ${esc(S.actor.name)} (${esc(S.actor.email)}), verified with your authenticator. Registration is linked to ${esc(e.name)}.</p>`;
    if (step === 1) b = `<p>Enter the official six-digit NAICS code; classification remains a candidate until reviewed.</p>` + input('naics', 'NAICS code', 'text', p.naics, 'pattern="[0-9]{6}" maxlength="6"') + select('model', 'Business model', S.catalog.archetypes.map((a) => [a.id, a.id + ' — ' + a.micro_profiles.map(pretty).join(' / ')]).concat([['SPECIALIST', 'Specialist review']]), p.model).replace('name="model"', 'name="model" id="model"') + `<label>Sub-industry<select name="micro" id="micro"></select></label>` + input('revenue', 'Annual revenue (USD)', 'number', p.revenue, 'min="0" step="0.01"') + input('yearEnd', 'Fiscal year end (MM-DD)', 'text', p.yearEnd, 'pattern="[0-9]{2}-[0-9]{2}"') + select('entityType', 'Entity type', ['LLC', 'S-Corp', 'C-Corp', 'Partnership', 'Nonprofit', 'Other'], p.entityType) + select('basis', 'Reporting basis', ['US_GAAP', 'Cash', 'Tax', 'Other / unsure'], p.basis) + S.catalog.flags.map((f) => select('flag_' + f.id, f.question, ['yes', 'no', 'unsure'], p.flags[f.id])).join('');
    if (step === 2) b = select('goal', 'Readiness goal', S.catalog.goals, p.goal) + `<h3>À la carte services</h3>${choices('services', S.catalog.services, p.services)}`;
    if (step === 3) b = `<p>Select systems to request. Connections are optional and are not activated by this form.</p>${choices('sources', S.catalog.sources, p.sources)}`;
    if (step === 4) b = note('No access is granted by default. After saving the profile, use Services & Access to request individual read-only grants. Provider authorization is separate and requires your approval in the provider.');
    if (step === 5) b = note('AI is off; all classifications and diagnostics are deterministic rules. Do not upload confidential documents here. Engagement agreements and tax-information consents are verified by Ledger District before activation.');
    if (step === 6) b = `<pre>${esc(JSON.stringify(p, null, 2))}</pre>${note('Saving this profile does not sign an engagement or grant source access.')}`;
    if (step === 7) b = `<p>Submit the registration for review. Ledger District records signed scope, legal gates and staff assignments before activation.</p>`;
    return card(`${String(step + 1).padStart(2, '0')} · ${headings[step]}`, `<progress max="8" value="${step + 1}"></progress><p class="small">Step ${step + 1} of 8</p><form id="wizard">${b}<div class="row">${step ? button('Back', 'wizard.back', 'class="secondary"') : ''}<button type="submit">${step === 7 ? 'Submit registration' : 'Continue'}</button></div></form>`);
  }
  function updateMicro() { const el = $('model'); if (!el || !draft) return; const a = S.catalog.archetypes.find((x) => x.id === el.value); $('micro').innerHTML = opts(a?.micro_profiles || ['specialist_review'], draft.profile.micro); }

  function engagement(e) {
    let html = '';
    if (role() === 'owner') {
      const eligible = S.members.filter((m) => m.role !== 'owner' && m.status !== 'disabled' && (m.role !== 'client' || m.tenant_id === e.tenantId));
      html += card('Assignment', table(['Member', 'Role', 'Status', 'Assignment'], eligible.map((m) => [esc(m.name), esc(pretty(m.role)), pill(m.status), e.assigned.includes(m.id) ? button('Remove', 'unassign:' + m.id, 'class="secondary"') : button('Assign', 'assign:' + m.id)])));
      html += card('Activation', `<p>Status: ${pill(e.status)}</p>${e.profile ? form('scope.approve', choices('keys', e.diagnostic.rows.map((r) => r.id), e.scope) + input('evidence', 'Signed scope reference'), 'Record signed scope') + form('legal.record', select('gate', 'Legal gate', ['engagement', 'taxUse', 'taxDisclosure']) + select('value', 'Verified status', ['signed_verified', 'not_applicable_reviewed', 'consent_verified', 'pending']) + input('evidence', 'Legal evidence reference'), 'Record verification') + button('Activate approved engagement', 'activate') + ' ' + button('Suspend', 'suspend', 'class="secondary"') : '<p>Waiting for the client registration.</p>'}`);
    }
    if (!e.profile) return html + note('No saved client profile.');
    const h = e.handoff;
    html += card('60-second classification', `<div class="grid"><div><div class="small">Archetype / tier</div><div class="metric">${esc(e.profile.route)} / ${esc(e.profile.tier)}</div><p>${esc(pretty(e.profile.micro))}</p></div><div><div class="small">Score / coverage</div><div class="metric">${h.header.score ?? '—'} / ${h.header.coverage}%</div></div><div><div class="small">Engagement letter</div>${pill(e.legal.engagement)}<p>Tax use: ${pill(e.legal.taxUse)} · disclosure: ${pill(e.legal.taxDisclosure)}</p></div></div>${Object.entries(e.profile.flags).map(([k, v]) => `<p>${esc(pretty(k))}: ${pill(v)} · observed ${pill(e.flagsObserved[k] || 'unknown')}</p>`).join('')}`);
    html += card('Module A — Immediate directives', `<p>${h.A.kickoff.map(esc).join('<br>')}</p><h3>Day-one access requests</h3>${h.A.accessRequests.map((x) => `<p>${esc(x)}</p>`).join('') || '<p>No systems requested.</p>'}<h3>Flag discrepancies</h3>${table(['Flag', 'Declared', 'Observed'], h.A.discrepancies.map((d) => [esc(pretty(d.flag)), esc(d.declared), esc(d.observed)]))}${['owner', 'reviewer'].includes(role()) ? form('flag.observe', select('key', 'Observed flag', S.catalog.flags.map((f) => f.id)) + select('value', 'Observation', ['yes', 'no', 'unsure']) + input('evidence', 'Evidence reference'), 'Record reviewed observation') : ''}`);
    html += card('Module B — Phase 0 remediation', table(['Finding', 'Priority', 'Scope', 'Acceptance'], h.B.map((x) => [esc(pretty(x.key)), pill(x.priority), esc(pretty(x.scope)), esc(x.acceptance)])) + (['owner', 'reviewer'].includes(role()) ? form('change.propose', select('key', 'Out-of-scope finding', e.diagnostic.rows.map((r) => r.id)) + input('scope', 'Proposed change scope'), 'Propose change order') : '') + table(['Finding', 'Scope', 'Status'], e.changeOrders.map((c) => [esc(pretty(c.key)), esc(c.scope), pill(c.state)])));
    html += card('Module C — Execution playbook', table(['Days', 'Procedure'], h.C.map((c) => [esc(c.days), esc(c.task)])));
    return html;
  }

  function access(e) {
    if (!e.profile) return note('Submit your registration first.');
    return card('My services', e.profile.services.map((s) => `<p>${esc(s)}</p>`).join('') + form('request.add', select('service', 'Request additional service', S.catalog.services), 'Request service') + table(['Request', 'Type', 'Status'], e.requests.map((r) => [esc(r.name || r.service), esc(r.type === 'software_inquiry' ? 'Software availability' : 'Professional service'), pill(r.state)])))
      + card('Financial access manager', form('grant.add', select('source', 'Source', e.profile.sourceChoices) + select('category', 'Data category', ['GL', 'Bank', 'Billing', 'Payroll summary', 'Fixed assets', 'Contracts', 'Tax summary']) + input('purpose', 'Purpose of access'), 'Record read-only permission') + table(['Source', 'Category', 'Permission', 'Status', 'Action'], e.grants.map((g) => [esc(g.source), esc(g.category), 'Read only', pill(g.revokedAt ? 'revoked' : g.connectionState), g.revokedAt ? '—' : button('Revoke', 'revoke:' + g.id, 'class="secondary"')])) + note('This records your authorization. A provider connection is made only after you approve it in that provider; you can revoke here at any time.'))
      + card('Change orders', table(['Scope', 'Status', 'Decision'], e.changeOrders.map((c) => [esc(c.scope), pill(c.state), c.state === 'proposed' && role() === 'client' ? button('Accept scope', 'change:' + c.id + ':accepted') + ' ' + button('Decline', 'change:' + c.id + ':declined', 'class="secondary"') : '—'])));
  }

  function compliance(e) {
    const d = e.diagnostic;
    if (!d) return note('Complete registration to generate applicable diagnostic checks.');
    const reviewer = ['owner', 'reviewer'].includes(role());
    let html = `<div class="grid"><div class="card"><div class="small">Readiness</div><div class="metric">${score(d)}</div></div><div class="card"><div class="small">Evidence coverage</div><div class="metric">${d.coverage == null ? '—' : esc(d.coverage) + '%'}</div></div><div class="card"><div class="small">Critical unresolved</div><div class="metric">${d.blockers?.length ?? '—'}</div></div></div>`;
    html += card('Deterministic evidence review', `<p>Release eligibility: ${pill(d.releaseEligible ? 'green' : 'blocked')}</p>${table(['Check', 'Result', 'Weight', 'Evidence'], d.rows.map((x) => [esc(pretty(x.id)), pill(x.result), esc(x.weight), esc(x.evidence || (staff() ? 'Not recorded' : 'Reviewed by Ledger District'))]))}${reviewer ? form('finding.record', select('key', 'Control', d.rows.map((r) => r.id)) + select('result', 'Reviewed outcome', ['unknown', 'green', 'yellow', 'red', 'not_applicable']) + input('evidence', 'Evidence reference (use unknown when unavailable)') + input('reason', 'Applicability explanation (enter N/A when not needed)'), 'Record assessment') : ''}${note('Readiness scoring is not a compliance certification. Missing evidence is unknown; statutory applicability and final accounting conclusions require qualified review.')}`);
    html += card('Obligation register', table(['Obligation', 'Authority', 'Due', 'Status', 'Action'], e.obligations.map((o) => [esc(o.title), esc(o.authority), esc(o.due), pill(o.state === 'open' && o.due < new Date().toISOString().slice(0, 10) ? 'red' : o.state), o.state === 'open' && reviewer ? form('obligation.resolve', hidden('obligationId', o.id) + input('evidence', 'Reviewed evidence reference'), 'Resolve') : '—'])) + (reviewer ? form('obligation.add', input('title', 'Applicable obligation') + input('authority', 'Authority / policy reference') + input('due', 'Verified due date', 'date'), 'Add obligation') : '') + note('Due dates must be independently verified. No automatic tax filings or blanket applicability assumptions.'));
    return html;
  }

  function texas(e) {
    const t = e.texas;
    return card('Texas public-record verification', `<p>${S.texasConfigured ? 'Texas Comptroller API credential configured.' : 'Texas Comptroller API credential not configured yet.'}</p>${note('Read-only official public records. Not confidential return information, actual tax debt or certification.')} ${role() === 'owner' ? form('texas.map', input('taxpayerId', 'Verified 11-digit Texas taxpayer ID', 'text', '', 'pattern="[0-9]{11}"') + input('evidence', 'Entity match evidence reference'), 'Record entity mapping') : ''}${['owner', 'reviewer'].includes(role()) ? button('Refresh public records', 'texas.refresh', S.texasConfigured ? '' : 'disabled') : ''}${t ? `<p>Retrieved: ${esc(t.retrievedAt)}</p><h3>Sales tax</h3><pre>${esc(JSON.stringify(t.sales, null, 2))}</pre><h3>Franchise tax</h3><pre>${esc(JSON.stringify(t.franchise, null, 2))}</pre><h3>Locations (first page only)</h3>${table(['Location', 'City', 'Status'], t.locations.rows.map((r) => [esc(r.LOCATION_NAME), esc(r.CITY), esc(r.STATUS)]))}<p>${esc(t.interpretation)}</p>` : '<p>No public-record lookup performed.</p>'}`);
  }

  function close(e) {
    return card('Monthly close periods', `${role() === 'owner' ? (S.rules.approved ? form('close.create', input('period', 'Reporting month', 'month'), 'Open approved close') : note('Close periods open once the financial rules are professionally approved.')) : ''}${table(['Period', 'Status', 'Approval stage', 'Action'], e.close.map((c) => { const n = c.approvals?.length ?? c.stage ?? 0; const required = ['preparer', 'reviewer', 'approver'][n]; return [esc(c.period), pill(c.state), esc(required ? pretty(required) + ' pending' : 'All three signed'), c.state === 'open' && role() === required ? form('close.sign', hidden('closeId', c.id) + input('evidence', 'Approved workpaper reference'), 'Sign stage') : '—']; }))}${note('Three different named people must sign in order. Close locks protect this workflow record; ledger posting restrictions require a separate verified integration.')}`);
  }

  function downloadCSV() {
    const rows = [['Company', 'Email', 'Source', 'Stage', 'Permission'], ...S.leads.map((l) => [l.company, l.email, l.source, l.stage, l.permission])];
    const q = (v) => '"' + String(v ?? '').replace(/^([=+\-@\t\r])/, "' $1").replaceAll('"', '""') + '"';
    const u = URL.createObjectURL(new Blob([rows.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = u; a.download = 'ledger-district-pipeline.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 500);
  }

  async function submitAuth(f, p) {
    const stage = f.dataset.stage;
    if (stage === 'login') { await api('login', { email: p.email, password: p.password }); authStage = 'mfa'; return renderAuth(); }
    if (stage === 'mfa') {
      try { await api('mfa', { code: p.code }); } catch (e) { if (e.status === 401 && /Sign in again/.test(e.message)) { authStage = 'login'; renderAuth(); } throw e; }
      authStage = 'login'; return reload();
    }
    if (stage === 'invite') {
      if (p.password !== p.confirm) throw new Error('Passwords do not match.');
      setup = await api('invite', { invite, step: 'accept', password: p.password }); authStage = 'enroll'; return renderAuth();
    }
    if (stage === 'enroll') { await api('invite', { invite, step: 'complete', code: p.code }); setup = null; invite = null; authStage = 'login'; return reload(); }
  }

  document.addEventListener('change', (e) => {
    if (e.target.id === 'engagement') { eid = e.target.value; draft = null; render(); }
    if (e.target.id === 'model') updateMicro();
  });
  document.addEventListener('submit', async (ev) => {
    const f = ev.target;
    if (!['auth', 'wizard', 'reverify'].includes(f.id) && !f.dataset.op) return;
    ev.preventDefault();
    const data = new FormData(f), p = Object.fromEntries(data), submit = f.querySelector('button[type=submit]');
    if (submit) submit.disabled = true;
    try {
      if (f.id === 'auth') return await submitAuth(f, p);
      if (f.id === 'reverify') {
        await api('reverify', { code: p.code });
        document.querySelector('.overlay')?.remove();
        const retry = pendingRetry; pendingRetry = null;
        if (retry) await retry();
        return;
      }
      if (f.id === 'wizard') {
        const d = draft.profile;
        if (step === 1) { for (const k of ['naics', 'model', 'micro', 'yearEnd', 'entityType', 'basis']) d[k] = p[k]; d.revenue = Number(p.revenue); for (const x of S.catalog.flags) d.flags[x.id] = p['flag_' + x.id]; }
        if (step === 2) { d.goal = p.goal; d.services = data.getAll('services'); if (!d.services.length) throw new Error('Select at least one service.'); }
        if (step === 3) d.sources = data.getAll('sources');
        if (step === 7) { await act('profile.save', { profile: d }); draft = null; page = role() === 'client' ? 'Services & Access' : 'Engagement'; render(); } else { step++; render(); }
        return;
      }
      const op = f.dataset.op;
      if (op === 'scope.approve') p.keys = data.getAll('keys');
      if (op === 'member.invite' && !p.tenantId) delete p.tenantId;
      if (op === 'lead.add' && !p.campaignId) delete p.campaignId;
      await act(op, p);
    } catch (e) { toast(e.message); } finally { if (submit && submit.isConnected) submit.disabled = false; }
  });
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-command]');
    if (!b) return;
    const c = b.dataset.command;
    try {
      if (c.startsWith('page:')) { page = c.slice(5); lastInvite = page === 'Team & clients' ? lastInvite : null; render(); return; }
      if (c === 'logout') { await api('logout', {}).catch(() => {}); S = null; authStage = 'login'; renderAuth(); return; }
      if (c === 'reverify.cancel') { pendingRetry = null; document.querySelector('.overlay')?.remove(); return; }
      if (c === 'wizard.back') { step = Math.max(0, step - 1); render(); return; }
      if (c === 'export') { downloadCSV(); return; }
      if (c === 'copy-invite') { await navigator.clipboard.writeText(lastInvite.url); toast('Invitation link copied.'); return; }
      if (c.startsWith('product:')) { await act('marketplace.request', { productId: c.slice(8) }); return; }
      if (c.startsWith('copy:')) { const x = S.campaigns.find((ca) => ca.id === c.slice(5)); await navigator.clipboard.writeText(x.copy + '\n' + x.link); toast('Copied campaign draft.'); return; }
      b.disabled = true;
      if (c === 'activate') await act('engagement.activate');
      else if (c === 'suspend') await act('engagement.suspend');
      else if (c.startsWith('suppress:')) await act('lead.suppress', { id: c.slice(9) });
      else if (c.startsWith('revoke:')) await act('grant.revoke', { grantId: c.slice(7) });
      else if (c.startsWith('assign:')) await act('assignment.set', { memberId: c.slice(7), assign: true });
      else if (c.startsWith('unassign:')) await act('assignment.set', { memberId: c.slice(9), assign: false });
      else if (c.startsWith('disable:')) { if (confirm('Disable this member? Their sessions end immediately.')) await act('member.disable', { memberId: c.slice(8) }); }
      else if (c.startsWith('task:')) await act('task.complete', { taskId: c.slice(5) });
      else if (c.startsWith('outbox:')) await act('outbox.review', { outboxId: c.slice(7) });
      else if (c.startsWith('change:')) { const [, changeId, decision] = c.split(':'); await act('change.decide', { changeId, decision }); }
      else if (c === 'texas.refresh') await act('texas.refresh');
    } catch (e) { toast(e.message); } finally { if (b.isConnected) b.disabled = false; }
  });
  reload().catch(() => { view.innerHTML = '<p>The workspace could not load. Try again shortly.</p>'; });
})();
