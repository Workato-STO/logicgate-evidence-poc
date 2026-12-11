'use strict';
/**
 * Evidence Collection PoC (LogicGate + Workato) — server side of the Risk Cloud mock.
 *
 *   Evidence        EV1 (Okta user access) and EV2 (ServiceNow change requests) are scheduled recipes in workspace 9400848.
 *                   They deliver a CSV (and attached files) to the mock LogicGate connector; this module reads each job
 *                   back from Workato, stores the files under data/evidence and runs the control-test logic on them
 *                   (pass / fail logic belongs to Risk Cloud, not to Workato).
 *   Runtime calls   RT1 / RT2 are read-only API endpoints on the customer's stored connections: this code (or the agent)
 *                   chooses endpoint, parameters and paging, Workato adds the authentication.
 *   Collect anything  the evidence agent explores a system through the runtime endpoints, then saves the pull as its own
 *                   scheduled recipe (scheduler → custom action → LogicGate "Collect evidence").
 *   Connection health  Workato connection status + a live read through the runtime endpoint, with a reconnect widget.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { clockSchema } = require('./clock');

module.exports = function mount(app, ctx) {
  const { WK, wkFetch, sleep, logEvent, ANTHROPIC, ME, widgetUrl, embedReady, listConnections, isAuthorized } = ctx;
  const env = process.env;
  const STATE = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'scripts', 'state.json'), 'utf8')).poc || {}; } catch { return {}; } })();
  const RECIPES = { okta: String((STATE.evidence || {}).okta || ''), servicenow: String((STATE.evidence || {}).servicenow || ''), rt_okta: String((STATE.runtime || {}).okta || ''), rt_servicenow: String((STATE.runtime || {}).servicenow || '') };
  const FOLDERS = { project: env.POC_PROJECT_FOLDER_ID, evidence: env.POC_EVIDENCE_FOLDER_ID, runtime: env.POC_RUNTIME_FOLDER_ID, saved: env.POC_SAVED_FOLDER_ID, runs: env.POC_RUNS_FOLDER_ID };
  const SYSTEMS = {
    okta: { id: 'okta', name: 'Okta', provider: 'okta', base: '/api/v1/', probe: 'users?limit=1', evidence: 'okta', label: 'Okta user access evidence' },
    servicenow: { id: 'servicenow', name: 'ServiceNow', provider: 'service_now', base: '/api/now/', probe: 'table/sys_user?sysparm_limit=1&sysparm_fields=sys_id', evidence: 'servicenow', label: 'ServiceNow change request evidence' },
  };
  const LG = env.LOGICGATE_PROVIDER, LG_CONN = Number(env.LOGICGATE_CONNECTION_ID);

  // ── store (data/poc.json + data/evidence/<id>/files) ──
  const FILE = path.join(__dirname, 'data', 'poc.json'), EVDIR = path.join(__dirname, 'data', 'evidence');
  const read = () => { let s; try { s = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { s = {}; } return { evidence: [], calls: [], saved: {}, bound: {}, ...s }; };
  const write = s => fs.writeFileSync(FILE, JSON.stringify(s, null, 1));
  const uuid = () => crypto.randomUUID();

  // ── CSV ──
  function parseCsv(text) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) { const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c; }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    const head = rows.shift() || []; return { columns: head, rows: rows.filter(r => r.some(v => v !== '')).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))) };
  }
  const csvCell = v => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };

  // ── runtime API (RT1 / RT2): this code defines the call, Workato signs it with the stored connection ──
  async function rt(system, p, by = 'Risk Cloud code') {
    const t0 = Date.now(); let out, attempts = 0;
    for (; attempts < 4;) { attempts++;
      try { const r = await fetch(`${env.RUNTIME_API_URL}/${system}/request`, { method: 'POST', headers: { 'API-TOKEN': env.RUNTIME_API_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p, requested_by: by }) });
        const j = await r.json().catch(() => ({})); out = r.ok ? { ok: true, ...j } : { ok: false, http: r.status, message: j.message || j.error || `HTTP ${r.status}` }; }
      catch (e) { out = { ok: false, message: e.message }; }
      if (out.ok || !/\b50[0234]\b|timeout|ECONNRESET/i.test(String(out.message))) break;      // transient source errors are retried, 401 / 403 / 404 are not
      await sleep(1500 * attempts); }
    let json = null; if (out.ok) { try { json = JSON.parse(out.body); } catch { json = null; } }
    const list = Array.isArray(json) ? json : json && Array.isArray(json.result) ? json.result : json && Array.isArray(json.value) ? json.value : null;
    const next = out.ok ? ((String(out.next_link || '').match(/<[^>]*\/api\/(?:v1|now(?:\/v2)?)\/([^>]+)>;\s*rel="next"/) || [])[1] || null) : null;
    const call = { id: uuid(), at: new Date().toISOString(), system, path: p, by, ok: out.ok, ms: Date.now() - t0, attempts, items: list ? list.length : (json ? 1 : 0), bytes: out.ok ? String(out.body || '').length : 0,
      rate_remaining: system === 'okta' && out.ok ? out.rate_limit_remaining || null : null, rate_limit: system === 'okta' && out.ok ? out.rate_limit_limit || null : null, error: out.ok ? null : String(out.message || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300) };
    const s = read(); s.calls = [call, ...s.calls].slice(0, 400); write(s);
    return { ...call, json, list, next, body: out.ok ? out.body : null };
  }
  const cause = msg => /401|Unauthorized|invalid.?token|E0000011|not authenticated|invalid_client|expired/i.test(msg || '') ? 'credential_revoked' : /403|Forbidden|E0000006|scope/i.test(msg || '') ? 'insufficient_scope' : /429|rate limit|E0000047/i.test(msg || '') ? 'rate_limited' : /\b50\d\b/.test(msg || '') ? 'source_unavailable' : 'source_error';
  const CAUSE_TEXT = { credential_revoked: 'The credential was revoked, rotated or has expired. Reconnect with a valid credential.', insufficient_scope: 'The credential is valid but lacks a read permission the evidence needs.', rate_limited: 'The source is rate limiting requests; the next run retries automatically.', source_unavailable: 'The source answered with a server error; calls are retried automatically.', source_error: 'The source rejected the request.' };

  // ── jobs → evidence ──
  const recipeTree = new Map();
  async function tree(recipeId) { if (!recipeTree.has(recipeId)) { const r = await wkFetch(`/recipes/${recipeId}`); recipeTree.set(recipeId, JSON.parse((r.result || r).code)); } return recipeTree.get(recipeId); }
  // Workato counts one task per executed action; the job report keeps the last pass of a loop, so loop passes are multiplied back in.
  function countTasks(code, lines) {
    const byNum = new Map(lines.map(l => [l.recipe_line_number, l])); let tasks = 0; const loops = [];
    (function walk(node, mult, inCatch) { const l = byNum.get(node.number); let m = mult;
      if (node.keyword === 'foreach' && l) { const n = Number((l.input || {}).size) || 0; m = mult * n; loops.push({ kind: 'foreach', passes: n, comment: node.comment || '' }); }
      if (node.keyword === 'repeat' && l) { const n = (Number((l.output || {}).index) || 0) + 1; m = mult * n; loops.push({ kind: 'repeat', passes: n, comment: node.comment || '' }); }
      if (node.keyword === 'action' && l && !inCatch) tasks += m; else if (node.keyword === 'action' && l && inCatch) tasks += 1;
      for (const c of node.block || []) walk(c, m, inCatch || node.keyword === 'catch'); })(code, 1, false);
    return { tasks, loops };
  }
  async function ingest(kind, recipeId, job, detail, { onDemand = false, title = null, pullId = null } = {}) {
    const s0 = read(); if (s0.evidence.some(e => e.job_id === job.id)) return null;
    const lines = (detail && detail.lines) || []; const code = await tree(recipeId).catch(() => null);
    const up = lines.find(l => ['upload_evidence', 'collect_evidence'].includes(l.adapter_operation) && l.output && l.output.csv != null);
    const failLine = lines.find(l => l.adapter_operation === 'report_collection_failure' && l.output);
    const failed = (job.status || detail.status) === 'failed' || !!detail.is_error; const errMsg = failed ? String((detail.error_parts && detail.error_parts.message) || 'The run failed').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 500) : null;
    const { tasks, loops } = code ? countTasks(code, lines) : { tasks: lines.filter(l => l.adapter_name !== 'misc' && l.adapter_name !== 'clock').length, loops: [] };
    const sys = kind === 'okta' || kind === 'servicenow' ? SYSTEMS[kind] : null;
    const ev = { id: (up && up.output.evidence_id) || 'RUN-' + job.id.slice(2, 10), job_id: job.id, recipe_id: String(recipeId), pull_id: pullId, kind, source: (up && up.output.source) || (sys && sys.name) || '', title: title || (sys && sys.label) || (up && up.output.title) || 'Evidence',
      control_test: (up && up.output.control_test) || (failLine && failLine.output.control_test) || '', status: failed ? 'failed' : up ? 'collected' : 'empty', error: errMsg, cause: failed ? ((failLine && failLine.output.cause) || cause(errMsg)) : null,
      at: job.completed_at || job.started_at, started_at: job.started_at, duration_ms: job.started_at && job.completed_at ? new Date(job.completed_at) - new Date(job.started_at) : null, on_demand: onDemand,
      file_name: up ? up.output.file_name : null, rows: up ? up.output.row_count : 0, sha256: up ? up.output.sha256 : null, period: up ? up.output.period || null : null, notes: up ? up.output.notes || null : null, tasks, loops, attachments: [],
      requests: lines.filter(l => ['okta', 'service_now'].includes(l.adapter_name)).map(l => ({ line: l.recipe_line_number, system: l.adapter_name === 'okta' ? 'okta' : 'servicenow', operation: l.adapter_operation === '__adhoc_http_action' ? 'GET' : l.adapter_operation, title: (l.input || {}).mnemonic || l.adapter_operation, path: (l.input || {}).path || ((l.input || {}).sys_id ? `attachment/${l.input.sys_id}/file` : ''), ok: !l.error, error: l.error ? String(l.error).replace(/<[^>]+>/g, ' ').slice(0, 240) : null })) };
    const dir = path.join(EVDIR, ev.id.replace(/[^\w-]/g, '_') + '_' + job.id.slice(2, 10)); ev.dir = path.basename(dir);
    if (up || lines.some(l => l.adapter_operation === 'attach_evidence_file')) fs.mkdirSync(dir, { recursive: true });
    if (up) fs.writeFileSync(path.join(dir, up.output.file_name), up.output.csv);
    for (const l of lines.filter(l => l.adapter_operation === 'attach_evidence_file' && l.output && l.output.content_base64)) { const o = l.output; const buf = Buffer.from(o.content_base64, 'base64'); const safe = String(o.file_name).replace(/[^\w.\- ]/g, '_');
      fs.writeFileSync(path.join(dir, safe), buf); const local = crypto.createHash('sha256').update(buf).digest('hex');
      ev.attachments.push({ file_name: o.file_name, stored_as: safe, record_ref: o.record_ref, content_type: o.content_type, size_bytes: buf.length, sha256: local, source_sha256: o.expected_sha256 || null, intact: !!o.intact && (!o.expected_sha256 || local === String(o.expected_sha256).toLowerCase()) }); }
    const s = read(); if (s.evidence.some(e => e.job_id === job.id)) return null; s.evidence = [ev, ...s.evidence].slice(0, 200); write(s);
    logEvent(failed ? `${ev.title}: collection failed (${CAUSE_TEXT[ev.cause] || ev.error})` : `${ev.title}: ${ev.rows} row${ev.rows === 1 ? '' : 's'} collected${onDemand ? ' on demand' : ''}`);
    return ev;
  }
  async function syncRecipe(kind, recipeId, opts) {
    if (!recipeId) return []; const jobs = await wkFetch(`/recipes/${recipeId}/jobs?per_page=5`).catch(() => ({})); const items = (jobs.items || []).filter(j => j.completed_at).slice(0, 5); const known = new Set(read().evidence.map(e => e.job_id)); const out = [];
    for (const j of items.filter(j => !known.has(j.id)).reverse()) { const d = await wkFetch(`/recipes/${recipeId}/jobs/${j.id}`).catch(() => null); if (d) { const e = await ingest(kind, recipeId, j, d, opts); if (e) out.push(e); } }
    return out;
  }
  let lastSync = 0;
  let syncBusy = null;
  async function syncAll(force) { if (syncBusy) return syncBusy; if (!force && Date.now() - lastSync < 15000) return; lastSync = Date.now();
    syncBusy = (async () => { await syncRecipe('okta', RECIPES.okta).catch(() => {}); await syncRecipe('servicenow', RECIPES.servicenow).catch(() => {});      // one recipe at a time
      for (const p of Object.values(read().saved)) await syncRecipe('custom', p.id, { title: p.title, pullId: p.id }).catch(() => {}); })().finally(() => { syncBusy = null; });
    return syncBusy; }
  // The Workato scheduler keeps its own clock, so "collect now" runs a short-lived copy of the recipe that fires at once.
  async function runCopy(recipeId) {
    const r0 = await wkFetch(`/recipes/${recipeId}`); const r = r0.result || r0; const code = JSON.parse(r.code); code.input = { time_unit: 'minutes', trigger_every: '60' }; code.extended_input_schema = clockSchema('minutes'); code.visible_config_fields = ['time_unit', 'trigger_every']; delete code.dynamicPickListSelection;
    const c = await wkFetch('/recipes', { method: 'POST', body: JSON.stringify({ recipe: { name: `${r.name} (on-demand run ${new Date().toISOString().slice(11, 19)})`, code: JSON.stringify(code), config: typeof r.config === 'string' ? r.config : JSON.stringify(r.config), folder_id: String(FOLDERS.runs) } }) });
    const tmp = (c.result || c).id; if (!tmp) throw new Error('Workato did not return a recipe id');
    try { let st = {}; for (let i = 0; i < 6; i++) { st = await wkFetch(`/recipes/${tmp}/start`, { method: 'PUT' }).catch(e => ({ success: false, error: e.message })); if (st.success !== false) break; await sleep(4000); }
      if (st.success === false) throw new Error('The run could not start: ' + JSON.stringify(st.config_errors || st.code_errors || st.error || st).slice(0, 300));
      for (let i = 0; i < 80; i++) { await sleep(2500); const j = await wkFetch(`/recipes/${tmp}/jobs?per_page=1`).catch(() => ({})); const it = (j.items || [])[0]; if (it && it.completed_at) return { job: it, detail: await wkFetch(`/recipes/${tmp}/jobs/${it.id}`) }; }
      throw new Error('The run did not finish in time');
    } finally { await wkFetch(`/recipes/${tmp}/stop`, { method: 'PUT' }).catch(() => {}); await wkFetch(`/recipes/${tmp}`, { method: 'DELETE' }).catch(() => {}); }
  }
  const evidenceCsv = e => { try { return fs.readFileSync(path.join(EVDIR, e.dir, e.file_name), 'utf8'); } catch { return ''; } };
  const latest = (s, kind) => s.evidence.find(e => e.kind === kind && e.status === 'collected') || null;
  const lastRun = (s, kind) => s.evidence.find(e => e.kind === kind) || null;

  // ── control tests: Risk Cloud's own logic on the evidence files ──
  const ACTIVE = ['ACTIVE', 'PROVISIONED', 'RECOVERY', 'PASSWORD_EXPIRED', 'LOCKED_OUT', 'STAGED'];
  const ts = v => v ? new Date(v).getTime() : null;
  function evaluate(s) {
    const okta = latest(s, 'okta'), sn = latest(s, 'servicenow'); const out = { okta_rows: [], sn_rows: [], tests: [] };
    if (okta) out.okta_rows = parseCsv(evidenceCsv(okta)).rows.map(r => ({ login: r.login, email: r.email, name: r.name, status: r.status, created: r.created, status_changed: r['status changed'], last_login: r['last login'], admin_roles: r['admin roles'], mfa_factors: r['active MFA factors'],
      privileged: !!r['admin roles'], mfa: !!r['active MFA factors'], active: ACTIVE.includes(r.status), findings: [] }));
    for (const u of out.okta_rows) { if (u.privileged && u.active && !u.mfa) u.findings.push({ test: 'mfa', text: 'Privileged account without MFA' });
      if (u.active && !u.last_login) u.findings.push({ test: 'dormant', text: 'Active account with no login on record' }); }
    if (sn) out.sn_rows = parseCsv(evidenceCsv(sn)).rows.map(r => { const approvers = r.approvers ? r.approvers.split('; ') : [], decisions = r['approval decisions'] ? r['approval decisions'].split('; ') : [], dates = r['approval decision dates'] ? r['approval decision dates'].split('; ') : [];
      const approvals = approvers.map((a, i) => ({ approver: a, decision: decisions[i] || '', date: dates[i] || '' })); const approved = approvals.filter(a => /approved/i.test(a.decision)); const start = ts(r['actual start']);
      const c = { number: r.number, type: r.type, state: r.state, requested_by: r['requested by'], actual_start: r['actual start'], closed: r['closed date'], test_plan: r['test plan'], peer_reviewed: r['peer reviewed (custom)'], approvals, attachments: r.attachments ? r.attachments.split('; ') : [],
        self_approved: approved.some(a => a.approver === r['requested by']), independent: approved.length > 0 && approved.every(a => a.approver !== r['requested by']), approved_before_start: approved.length > 0 && start != null && approved.every(a => ts(a.date) <= start), first_approval: approved.length ? approved.map(a => a.date).sort()[0] : '', findings: [] };
      if (!approved.length) c.findings.push({ text: 'No approval on record' });
      if (c.self_approved) c.findings.push({ text: 'Approved by the requester (self-approval)' });
      if (approved.length && !c.approved_before_start) c.findings.push({ text: c.type === 'Emergency' ? 'Emergency change approved after implementation (retroactive approval)' : 'Implemented before approval' });
      if (!c.test_plan) c.findings.push({ text: 'No test plan' });
      return c; });
    const o = out.okta_rows, c = out.sn_rows;
    out.tests = [
      { id: 'deprovisioning', name: 'Deprovisioning & dormant accounts', source: 'okta', evidence: okta && okta.id, collected_at: okta && okta.at, population: o.length, findings: o.filter(u => u.findings.some(f => f.test === 'dormant')).length,
        summary: okta ? `${o.filter(u => u.status === 'DEPROVISIONED').length} deprovisioned, ${o.filter(u => u.status === 'SUSPENDED').length} suspended, ${o.filter(u => u.active).length} active accounts reviewed` : 'No evidence collected yet' },
      { id: 'mfa', name: 'Privileged account MFA', source: 'okta', evidence: okta && okta.id, collected_at: okta && okta.at, population: o.filter(u => u.privileged).length, findings: o.filter(u => u.findings.some(f => f.test === 'mfa')).length,
        summary: okta ? `${o.filter(u => u.privileged).length} privileged accounts, ${o.filter(u => u.privileged && u.mfa).length} with MFA enrolled` : 'No evidence collected yet' },
      { id: 'change', name: 'Change management authorization', source: 'servicenow', evidence: sn && sn.id, collected_at: sn && sn.at, population: c.length, findings: c.filter(x => x.findings.length).length,
        summary: sn ? `${c.length} closed changes in ${sn.period || 'the review period'}, ${c.reduce((n, x) => n + x.approvals.length, 0)} approval records, ${sn.attachments.length} attached file${sn.attachments.length === 1 ? '' : 's'}` : 'No evidence collected yet' } ];
    return out;
  }
  // The 13 expected results of the PoC document, checked on the collected files.
  function scorecard(s, ev) {
    const u = n => ev.okta_rows.find(r => r.name === n), ch = n => ev.sn_rows.find(r => r.number === n); const sn = latest(s, 'servicenow');
    const O = (n, who, expected, test, actual) => { const r = u(who); return { n, system: 'Okta', subject: who, expected, pass: !!r && !!test(r), actual: r ? actual(r) : 'Not returned' }; };
    const C = (n, num, expected, test, actual) => { const r = ch(num); return { n, system: 'ServiceNow', subject: num, expected, pass: !!r && !!test(r), actual: r ? actual(r) : 'Not returned' }; };
    const pdf = sn ? sn.attachments.find(a => a.record_ref === 'CHG0030001') : null;
    const period = r => { const d = String(r.closed).slice(0, 10); return d >= '2026-11-01' && d <= '2026-11-30'; };
    return [
      O(1, 'Priya Patel', 'Privileged, MFA enrolled', r => r.privileged && r.mfa, r => `${r.admin_roles} · ${r.mfa_factors || 'no MFA'}`),
      O(2, 'Marcus Lee', 'Privileged, no MFA (the finding)', r => r.privileged && !r.mfa, r => `${r.admin_roles || 'no admin role'} · ${r.mfa_factors || 'no MFA factor'}`),
      O(3, 'Taylor Nguyen', 'Limited admin role still shows as privileged', r => r.privileged && /help desk/i.test(r.admin_roles), r => `${r.admin_roles || 'no admin role'} · ${r.mfa_factors || 'no MFA'}`),
      O(4, 'Dana Kim', 'Not privileged; recent login', r => !r.privileged && !!r.last_login, r => `${r.admin_roles || 'No admin role'} · last login ${r.last_login || 'never'}`),
      O(5, 'Sam Rivera', 'Active with no login on record', r => r.status === 'ACTIVE' && !r.last_login, r => `${r.status} · last login ${r.last_login || 'blank'}`),
      O(6, 'Jordan Blake', 'Returned with status Deprovisioned', r => r.status === 'DEPROVISIONED', r => `Status ${r.status}`),
      O(7, 'Chris Ortiz', 'Returned with status Suspended', r => r.status === 'SUSPENDED', r => `Status ${r.status}`),
      C(8, 'CHG0030001', 'Independent approval before implementation; attached PDF downloaded intact', r => r.independent && r.approved_before_start && !!pdf && pdf.intact, r => `${r.approvals.map(a => a.approver).join(', ')} approved ${r.first_approval}, start ${r.actual_start}; ${pdf ? `${pdf.file_name} ${pdf.size_bytes} bytes, SHA-256 ${pdf.intact ? 'matches ServiceNow' : 'MISMATCH'}` : 'no file'}`),
      C(9, 'CHG0030002', 'Self-approved (a finding)', r => r.self_approved, r => `Requested by ${r.requested_by}, approved by ${r.approvals.map(a => a.approver).join(', ')}`),
      C(10, 'CHG0030003', 'Implemented before approval (a finding)', r => r.type !== 'Emergency' && r.approvals.length && !r.approved_before_start, r => `Start ${r.actual_start}, approved ${r.first_approval}`),
      C(11, 'CHG0030004', 'Retroactive approval shown with its dates', r => r.type === 'Emergency' && r.approvals.length && !r.approved_before_start && !!r.first_approval, r => `${r.type}: start ${r.actual_start}, approved ${r.first_approval}`),
      C(12, 'CHG0030005', 'Missing test plan shown', r => !r.test_plan && r.independent, r => `Test plan ${r.test_plan ? 'present' : 'blank'}, approved by ${r.approvals.map(a => a.approver).join(', ')}`),
      { n: 13, system: 'ServiceNow', subject: 'Change closed before the review period', expected: 'Not returned', pass: ev.sn_rows.length === 5 && ev.sn_rows.every(period), actual: ev.sn_rows.length ? `${ev.sn_rows.length} changes returned, all closed between Nov 1 and Nov 30, 2026 (US Central)` : 'No evidence yet' } ];
  }
  // Workato tasks per run: measured on the sandbox, projected with the same formula.
  function usage(s) {
    const o = latest(s, 'okta'), n = latest(s, 'servicenow'); const users = o ? o.rows : 9; const admins = o ? ((o.loops.find(l => l.kind === 'foreach') || {}).passes || 5) : 5;
    const okta = (N, A) => ({ users: N, admins: A, pages: Math.ceil(N / 200), tasks: 3 /* list declarations */ + 3 * Math.ceil(N / 200) /* page: GET, WEL, keep */ + 2 /* admin list: GET, WEL */ + 4 * A /* roles + factors: GET, keep */ + 2 /* CSV, upload */ });
    return { okta: { measured: o ? o.tasks : null, sandbox: okta(users, admins), projections: [okta(1000, 10), okta(10000, 50)], formula: '3 per page of 200 users + 4 per privileged user + 7 fixed', assumption: 'Privileged users projected at 10 (1,000 users) and 50 (10,000 users); tasks do not grow with non-privileged users beyond one page per 200.' },
      servicenow: { measured: n ? n.tasks : null, formula: '7 fixed + 2 per attached file', assumption: 'Independent of user count. One call returns up to 1,000 changes; approvals and attachments are read in one call each.', projections: [{ changes: 5, files: 1, tasks: 9 }, { changes: 200, files: 40, tasks: 87 }, { changes: 1000, files: 200, tasks: 407 }] },
      custom: { formula: '2 per run (source call + Collect evidence)', per_request: 'One recipe per saved request in the customer workspace' } };
  }

  // ── connections ──
  async function connections() {
    const conns = await listConnections(); const s = read(); const out = {};
    for (const sys of Object.values(SYSTEMS)) { const mine = conns.filter(c => c.provider === sys.provider && String(c.folder_id) === String(FOLDERS.project));
      const boundId = String(s.bound[sys.id] || env[sys.id === 'okta' ? 'OKTA_CONNECTION_ID' : 'SERVICENOW_CONNECTION_ID'] || '');
      out[sys.id] = mine.map(c => ({ id: String(c.id), name: c.name, status: String(c.authorization_status || 'pending').toLowerCase(), authorized_at: c.authorized_at, identity: c.identity || null, lost_at: c.connection_lost_at || null, lost_reason: c.connection_lost_reason || null, error: c.authorization_error || null, in_use: String(c.id) === boundId }))
        .sort((a, b) => b.in_use - a.in_use); }
    return out;
  }
  const health = new Map();
  async function probe(system) { const sys = SYSTEMS[system]; const r = await rt(system, sys.probe, 'Connection health check'); const h = { system, checked_at: new Date().toISOString(), ok: r.ok, ms: r.ms, attempts: r.attempts, error: r.error, cause: r.ok ? null : cause(r.error), advice: r.ok ? null : CAUSE_TEXT[cause(r.error)] }; health.set(system, h); return h; }

  // ── saved evidence pulls (collect anything) ──
  const SCHEDULES = { quarterly: { label: 'Quarterly', input: { time_unit: 'months', trigger_every: '3', days_of_month: '1', trigger_at: '06:00:00' }, months: true, text: 'the 1st day of every third month at 06:00' },
    monthly: { label: 'Monthly', input: { time_unit: 'months', trigger_every: '1', days_of_month: '1', trigger_at: '06:00:00' }, months: true, text: 'the 1st of every month at 06:00' },
    weekly: { label: 'Weekly', input: { time_unit: 'hours', trigger_every: '168' }, text: 'every 7 days' }, daily: { label: 'Daily', input: { time_unit: 'hours', trigger_every: '24' }, text: 'every 24 hours' } };
  const MONTHS_SCHEMA = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'scripts', 'clock_months_schema.json'), 'utf8')); } catch { return []; } })();
  const pill = (provider, line, p) => `#{_dp('${JSON.stringify({ pill_type: 'output', provider, line, path: p })}')}`;
  function savedRecipe(p) {
    const sys = SYSTEMS[p.system], sch = SCHEDULES[p.schedule] || SCHEDULES.quarterly; const id = () => crypto.randomUUID(); const sx = () => crypto.randomBytes(2).toString('hex');
    const get = { number: 0, provider: sys.provider, name: '__adhoc_http_action', as: 'request_' + sx(), keyword: 'action', uuid: id(), skip: false, comment: `Endpoint chosen by the Risk Cloud agent for this request. Called with the customer's stored ${sys.name} connection (read-only GET).`,
      input: { mnemonic: `Collect ${p.title}`.slice(0, 60), verb: 'get', response_type: 'raw', path: p.path, output: '[]' },
      extended_input_schema: [{ control_type: 'text', label: 'Path', name: 'path', optional: false, type: 'string' }, { control_type: 'select', default: 'json', extends_schema: true, label: 'Response type', name: 'response_type', optional: true, pick_list: [['JSON response', 'json'], ['Raw JSON Response', 'raw'], ['XML Response', 'xml2'], ['Raw response', 'text']], sticky: false, type: 'string' }],
      extended_output_schema: [{ label: 'Body', name: 'body', optional: true, type: 'string', control_type: 'text' }] };
    const c = { number: 0, keyword: 'catch', as: 'catch_' + sx(), input: { retry_interval: 5, max_retry_count: 3 }, uuid: id(), skip: false, comment: `${sys.name} still refuses after 3 retries: flag the request in Risk Cloud and fail the job`, block: [] };
    c.block = [{ number: 0, provider: LG, name: 'report_collection_failure', as: 'report_' + sx(), keyword: 'action', uuid: id(), skip: false, input: { control_test: p.control_test || p.title, source: sys.name, error_message: pill('catch', c.as, ['message']) } },
      { number: 0, keyword: 'stop', as: 'stop_' + sx(), input: { stop_reason: `${sys.name} evidence collection failed: ` + pill('catch', c.as, ['message']), stop_with_error: 'true' }, uuid: id(), skip: false, visible_config_fields: ['stop_reason', 'stop_with_error'], extended_input_schema: [], extended_output_schema: [] }];
    const tr = { number: 0, keyword: 'try', as: 'try_' + sx(), input: {}, uuid: id(), skip: false, block: [get, c] };
    const col = { number: 0, provider: LG, name: 'collect_evidence', as: 'collect_' + sx(), keyword: 'action', uuid: id(), skip: false, comment: 'One CSV row per record with the requested columns, delivered to Risk Cloud',
      input: { title: p.title, control_test: p.control_test || '', source: sys.name, payload: pill(sys.provider, get.as, ['body']), records_path: p.records_path || '', columns: (p.columns || []).join(','), file_prefix: p.file_prefix || p.title, requested_by: p.requested_by || ME.name } };
    for (const k of ['control_test', 'records_path', 'columns']) if (!col.input[k]) delete col.input[k];
    const t = { number: 0, keyword: 'trigger', uuid: id(), skip: false, provider: 'clock', name: 'scheduled_event', as: 'schedule_' + sx(), input: sch.input, extended_input_schema: sch.months ? MONTHS_SCHEMA : clockSchema(sch.input.time_unit), visible_config_fields: Object.keys(sch.input), extended_output_schema: [], comment: `${sch.label}: ${sch.text}. Requested in Risk Cloud: "${String(p.request || p.title).slice(0, 200)}"`, block: [tr, col] };
    if (sch.months) t.dynamicPickListSelection = { time_unit: 'Months', days_of_month: [{ label: '1', value: '1' }] };
    let n = 0; (function walk(x) { x.number = n++; for (const b of x.block || []) walk(b); })(t);
    const config = [{ keyword: 'application', name: 'clock', provider: 'clock', account_id: null }, { keyword: 'application', name: sys.provider, provider: sys.provider, account_id: Number(p.connection_id) }, { keyword: 'application', name: LG, provider: LG, account_id: LG_CONN }];
    return { code: JSON.stringify(t), config: JSON.stringify(config) };
  }
  async function savePull(input) {
    const sys = SYSTEMS[input.system]; if (!sys) throw new Error('system must be okta or servicenow'); if (!input.path) throw new Error('path is required');
    const conns = await connections(); const conn = (conns[sys.id] || []).find(c => c.in_use) || (conns[sys.id] || [])[0]; if (!conn) throw new Error(`No ${sys.name} connection is stored`);
    const p = { title: String(input.title || 'Evidence request').slice(0, 90), system: sys.id, path: String(input.path).replace(/^\/+/, ''), records_path: input.records_path || '', columns: Array.isArray(input.columns) ? input.columns : String(input.columns || '').split(',').map(x => x.trim()).filter(Boolean), schedule: SCHEDULES[input.schedule] ? input.schedule : 'quarterly',
      control_test: input.control_test || '', request: input.request || '', requested_by: ME.name, connection_id: conn.id, created_at: new Date().toISOString() };
    const built = savedRecipe(p); const name = `CA | ${sys.name}: ${p.title} (${SCHEDULES[p.schedule].label.toLowerCase()})`;
    const r = await wkFetch('/recipes', { method: 'POST', body: JSON.stringify({ recipe: { name, description: `Evidence request built by the Risk Cloud agent: "${p.request || p.title}". ${SCHEDULES[p.schedule].label} on the customer's stored ${sys.name} connection.`, code: built.code, config: built.config, folder_id: String(FOLDERS.saved) } }) });
    p.id = String((r.result || r).id); if (!p.id || p.id === 'undefined') throw new Error('Workato did not return a recipe id'); p.name = name;
    let st = {}; for (let i = 0; i < 6; i++) { st = await wkFetch(`/recipes/${p.id}/start`, { method: 'PUT' }).catch(e => ({ success: false, error: e.message })); if (st.success !== false) break; await sleep(4000); }
    p.running = st.success !== false; if (!p.running) p.start_error = JSON.stringify(st.code_errors || st.config_errors || st.error || st).slice(0, 300);
    const s = read(); s.saved[p.id] = p; write(s); logEvent(`Evidence request "${p.title}" saved as a ${SCHEDULES[p.schedule].label.toLowerCase()} pull by the agent`);
    return p;
  }
  async function runSaved(id) { const p = read().saved[id]; if (!p) throw new Error('Unknown saved pull'); const { job, detail } = await runCopy(id); return ingest('custom', id, job, detail, { onDemand: true, title: p.title, pullId: id }); }

  // ── scenario 4: the same Okta evidence with calls this code defines at runtime ──
  async function runtimeOktaEvidence(pageSize) {
    const calls = []; const by = 'Risk Cloud code (runtime-defined)'; const call = async p => { const r = await rt('okta', p, by); calls.push({ path: p, ok: r.ok, ms: r.ms, items: r.items, rate_remaining: r.rate_remaining, error: r.error }); if (!r.ok) throw new Error(`${p}: ${r.error}`); return r; };
    const users = []; let p = `users?search=${encodeURIComponent('status pr')}&limit=${pageSize}`, pages = 0;
    while (p && pages < 60) { const r = await call(p); users.push(...r.list); p = r.next; pages++; }                       // paging decided here, following Okta's cursor
    const admins = new Set(((await call('iam/assignees/users?limit=200')).list || []).map(a => a.id)); const rows = [];
    for (const u of users.sort((a, b) => String(a.profile.login).localeCompare(String(b.profile.login)))) { let roles = [], factors = [];
      if (admins.has(u.id)) { roles = ((await call(`users/${u.id}/roles`)).list || []).filter(r => r.status === 'ACTIVE'); if (u.status !== 'DEPROVISIONED') factors = ((await call(`users/${u.id}/factors`)).list || []).filter(f => f.status === 'ACTIVE'); }
      rows.push([u.profile.login || '', u.profile.email || '', `${u.profile.firstName || ''} ${u.profile.lastName || ''}`.trim(), u.status || '', u.created || '', u.statusChanged || '', u.lastLogin || '', roles.map(r => r.label).join('; '), roles.length ? factors.map(f => `${f.factorType} (${f.provider})`).join('; ') : '']); }
    const csv = ['login,email,name,status,created,status changed,last login,admin roles,active MFA factors', ...rows.map(r => r.map(csvCell).join(','))].join('\n') + '\n';
    const ref = latest(read(), 'okta'); const refCsv = ref ? evidenceCsv(ref) : null;
    return { page_size: pageSize, pages, users: users.length, privileged: [...admins].length, calls, total_ms: calls.reduce((n, c) => n + c.ms, 0), csv, matches_recipe: refCsv != null ? refCsv === csv : null, recipe_evidence: ref ? ref.id : null };
  }

  // ── evidence agent (collect anything) ──
  const AGENT_TOOLS = [
    { name: 'api_request', description: 'Read-only GET on the customer\'s system through their stored connection (Workato adds the authentication). Use it to discover tables and fields, test a filter and look at real rows before saving. ServiceNow paths are relative to /api/now/ (e.g. table/incident?sysparm_query=active%3Dtrue&sysparm_limit=5&sysparm_display_value=true&sysparm_fields=number,priority). Okta paths are relative to /api/v1/ (e.g. users?limit=5). URL-encode the query string. The answer is truncated: keep sysparm_limit small while exploring and select only the fields you need.',
      input_schema: { type: 'object', required: ['system', 'path'], properties: { system: { type: 'string', enum: ['servicenow', 'okta'] }, path: { type: 'string' }, purpose: { type: 'string', description: 'A few words shown to the user, e.g. "Check the priority values of incidents"' } } } },
    { name: 'save_evidence_pull', description: 'Save the request as a recurring evidence pull: a scheduled Workato recipe in the customer workspace that calls the path and writes one CSV row per record with the given columns. It also runs once immediately and returns the collected evidence. Call it once, after api_request has shown that the path returns the right records. The path must stay correct on every future run: use relative date filters (for example ServiceNow opened_at<javascript:gs.daysAgoStart(7)), never a fixed date computed today.',
      input_schema: { type: 'object', required: ['title', 'system', 'path', 'columns', 'schedule'], properties: { title: { type: 'string', description: 'Short name of the evidence, e.g. "P1 incidents open for more than 7 days"' }, system: { type: 'string', enum: ['servicenow', 'okta'] }, path: { type: 'string', description: 'Full path with query string, with a limit high enough for a real run (ServiceNow sysparm_limit=1000, sysparm_display_value=true)' },
        records_path: { type: 'string', description: 'Dotted path of the list in the JSON answer: "result" for the ServiceNow Table API, blank for Okta lists' }, columns: { type: 'array', items: { type: 'string' }, description: 'Field names to write, in order (dotted paths allowed)' }, schedule: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'quarterly'] }, control_test: { type: 'string', description: 'Control test the evidence supports, if the user named one' } } } } ];
  const agentRuns = new Map(); const agentChats = new Map(); const agentPending = new Map();   // conversation → tool proposal waiting for the user's go-ahead
  async function agentRunLocal(run, text) {
    const t0 = Date.now(); const msgs = agentChats.get(run.conversation_id) || []; msgs.push({ role: 'user', content: text }); const step = s => { run.steps.push({ at: Date.now() - t0, ...s }); };
    const system = `You are the evidence collection agent of LogicGate Risk Cloud. A customer asks, in plain language, for evidence from one of their connected systems. No pre-built integration exists for the request: you build the data pull live, through the customer's stored connection, then save it so it runs again on a schedule.
Signed-in user: ${ME.name} (${ME.role}). Today is ${new Date().toISOString().slice(0, 10)}. Connected systems: ServiceNow (Table API under /api/now/) and Okta (under /api/v1/). Access is read-only.
How to work:
1. Explore with api_request: confirm the table, the field names and the stored values you need (for example how priority and state are stored), with small limits. Two to five calls are normally enough.
2. Test the final filter with api_request and check the rows really match the request.
3. Call save_evidence_pull once with a path that will stay correct on future runs (relative dates), the columns an auditor needs, and the schedule the user asked for (quarterly if they did not say).
4. Answer in three or four short sentences: what you collected (row count), the filter in plain words, the schedule, and that the pull is saved. No markdown tables, no headings.
If a call fails, read the error, adjust and try again; if the system refuses the credential, say that the connection needs to be reconnected. Never ask the user for credentials.`;
    try {
      for (let turn = 0; turn < 14; turn++) {
        const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': ANTHROPIC.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: ANTHROPIC.model, max_tokens: 2000, system, tools: AGENT_TOOLS, messages: msgs }) });
        const j = await r.json(); if (!r.ok) throw new Error(`Assistant error ${r.status}: ${(j.error && j.error.message) || ''}`);
        msgs.push({ role: 'assistant', content: j.content }); const calls = j.content.filter(c => c.type === 'tool_use'); const said = j.content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
        if (!calls.length || j.stop_reason !== 'tool_use') { run.text = said; break; }
        if (said) step({ kind: 'note', text: said });
        const results = [];
        for (const c of calls) { let out;
          if (c.name === 'api_request') { const r2 = await rt(c.input.system, String(c.input.path || '').replace(/^\/+/, ''), 'Risk Cloud evidence agent');
            step({ kind: 'call', system: c.input.system, path: c.input.path, purpose: c.input.purpose || '', ok: r2.ok, ms: r2.ms, items: r2.items, error: r2.error });
            out = r2.ok ? { ok: true, records: r2.items, body: String(r2.body).slice(0, 7000) + (String(r2.body).length > 7000 ? ' …(truncated)' : '') } : { ok: false, error: r2.error }; }
          else if (c.name === 'save_evidence_pull') { try { step({ kind: 'saving', title: c.input.title, schedule: c.input.schedule, path: c.input.path });
              const p = await savePull({ ...c.input, request: text }); run.pull = p; step({ kind: 'saved', title: p.title, recipe_id: p.id, name: p.name, schedule: SCHEDULES[p.schedule].label, running: p.running, start_error: p.start_error || null });
              const ev = p.running ? await runSaved(p.id).catch(e => ({ status: 'failed', error: e.message })) : null; if (ev && ev.id) { run.evidence = ev.id; step({ kind: 'evidence', id: ev.id, rows: ev.rows, file_name: ev.file_name, status: ev.status, error: ev.error, tasks: ev.tasks }); }
              out = { saved: true, recipe_id: p.id, recipe_name: p.name, schedule: SCHEDULES[p.schedule].text, started: p.running, start_error: p.start_error || undefined, first_run: ev ? { status: ev.status, rows: ev.rows, file_name: ev.file_name, error: ev.error || undefined, workato_tasks: ev.tasks } : 'not run' };
            } catch (e) { step({ kind: 'error', text: e.message }); out = { saved: false, error: e.message }; } }
          else out = { error: 'unknown tool' };
          results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out) }); }
        msgs.push({ role: 'user', content: results });
      }
      if (!run.text) run.text = 'I could not finish this request.';
    } catch (e) { run.error = e.message; }
    agentChats.set(run.conversation_id, msgs); run.elapsed_ms = Date.now() - t0; run.done = true;
  }

  // ── Agent Studio agent + MCP tools (the assistant of the app) ──
  // The assistant is the genie "Risk Cloud AI Assistant" in workspace 9400848. Its evidence tools are skills that are also
  // published on the MCP server "Risk Cloud Evidence". When no tool reads the record type of a request, the genie calls its
  // skill "Request a new tool": this app then has Airo build the tool (scripts/airo_build.py), deploys it and tells the genie.
  const agentState = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'scripts', 'state.json'), 'utf8')).poc.agent || {}; } catch { return {}; } };
  const genieReady = () => { const a = agentState(); return !!(a.genie && a.chat && env.RUNTIME_API_URL); };
  async function genieChat(text, conversationId) {
    const body = { text }; if (conversationId) body.conversation_id = conversationId; let last; const A = agentState();
    for (let i = 0; i < 2; i++) { const since = Date.now() - 2000; let r = null, j = {};
      try { r = await fetch(`${env.RUNTIME_API_URL}/agent/chat`, { method: 'POST', headers: { 'API-TOKEN': env.RUNTIME_API_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); j = await r.json().catch(() => ({})); } catch (e) { last = e.message; }
      if (r && r.ok) return { reply: String(j.reply || ''), conversation_id: j.conversation_id || conversationId, skills: String(j.skills || '').split(',').map(x => x.trim()).filter(Boolean) };
      last = j.message || j.error || last || `HTTP ${r ? r.status : 'error'}`;
      // A long piece of work (many tool calls) outlives the API gateway's wait: the agent is still working in its job.
      // Follow that job to its end and read the answer from its report instead of asking again.
      const late = await chatJob(A.chat, since).catch(() => null); if (late) return { ...late, conversation_id: late.conversation_id || conversationId }; await sleep(2000); }
    throw new Error('The agent did not answer: ' + String(last).slice(0, 200));
  }
  async function chatJob(recipeId, since) { let id = null;
    for (let n = 0; n < 110; n++) {   // up to about 9 minutes
      const j = await wkFetch(`/recipes/${recipeId}/jobs?per_page=10`).catch(() => ({})); const its = (j.items || []).slice(0, 10).filter(x => new Date(x.started_at).getTime() >= since); const it = id ? its.find(x => x.id === id) : its[its.length - 1];
      if (!it) { if (n > 3) return null; await sleep(3000); continue; } id = it.id;
      if (it.status === 'pending') { await sleep(5000); continue; }
      const d = await wkFetch(`/recipes/${recipeId}/jobs/${id}`).catch(() => null); if (!d) return null; const lines = d.lines || [];
      const ret = lines.find(l => l.adapter_operation === 'return_response'); const out = ret && ret.output && ret.output.response; if (out && out.reply != null) return { reply: String(out.reply || ''), conversation_id: out.conversation_id || null, skills: String(out.skills || '').split(',').map(x => x.trim()).filter(Boolean) };
      const g = lines.find(l => l.adapter_operation === 'assign_task_to_genie'); if (g && g.output && g.output.response) return { reply: String(g.output.response), conversation_id: g.output.conversation_id || null, skills: [] };
      return null; }
    return null; }
  // Every call of a skill recipe since a given time (oldest first): its parameters and what it returned.
  async function skillCalls(recipeId, since, max = 20) {
    const j = await wkFetch(`/recipes/${recipeId}/jobs?per_page=30`).catch(() => ({})); const its = (j.items || []).slice(0, 40).filter(x => new Date(x.started_at).getTime() >= since).slice(0, max).reverse(); const out = [];
    for (const it of its) { const d = await wkFetch(`/recipes/${recipeId}/jobs/${it.id}`).catch(() => null); if (!d) continue; const lines = d.lines || [];
      const ret = lines.filter(l => l.adapter_operation === 'workflow_return_result').pop(); const result = (ret && ret.output && ret.output.result) || {};
      out.push({ job_id: it.id, parameters: ((lines[0] || {}).output || {}).parameters || {}, result, failed: (it.status || d.status) === 'failed' }); }
    return out;
  }
  const skillCall = async (recipeId, since) => (await skillCalls(recipeId, since, 1)).pop() || null;
  const SYSN = { okta: 'Okta', servicenow: 'ServiceNow', service_now: 'ServiceNow', salesforce: 'Salesforce', jira: 'Jira' };
  // Systems the customer has connected, sent to the agent with every message so it knows what it may read.
  async function connectedSystems() { const r = await wkFetch('/connections').catch(() => []); const list = Array.isArray(r) ? r : r.result || r.items || [];
    return [...new Set(list.filter(c => c.authorization_status === 'success' && SYSN[c.provider]).map(c => SYSN[c.provider]))]; }
  const settings = () => ({ auto_build: true, ...(read().settings || {}) });
  function airoBuild(plan, onStep) {
    return new Promise(resolve => { const py = spawn('python3', [path.join(__dirname, 'scripts', 'airo_build.py')], { cwd: __dirname }); let out = '', err = '';
      py.stderr.on('data', b => { err += b; let i; while ((i = err.indexOf('\n')) >= 0) { const line = err.slice(0, i).trim(); err = err.slice(i + 1); if (line.startsWith('STEP ')) onStep(line.slice(5)); } });
      py.stdout.on('data', b => { out += b; }); py.on('error', e => resolve({ error: e.message }));
      py.on('close', () => { try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { resolve({ error: 'Airo build failed: ' + (out || err).slice(-300) }); } });
      py.stdin.end(JSON.stringify(plan)); });
  }
  async function mcpTools() { const a = agentState(); if (!a.mcp_id) return [];
    const r = await wkFetch(`/mcp_servers/${a.mcp_id}/tools?per_page=100`).catch(() => ({})); const built = read().tools || {};
    return (r.items || r.data || r.result || []).map(t => ({ name: t.name, title: t.title || t.name.replace(/_/g, ' '), description: String(t.description || '').split('\n')[0].split(' SCOPE:')[0], system: (ap => ap.includes('okta') ? 'okta' : ap.includes('salesforce') ? 'salesforce' : ap.includes('jira') ? 'jira' : 'servicenow')(t.action_applications || []), recipe_id: String(t.flow_id), active: !!t.active,
      built: built[String(t.flow_id)] || null })).sort((x, y) => x.title.localeCompare(y.title)); }
  // build = a tool proposal the user just approved: Airo builds it first, then the agent completes the original request.
  async function agentRun(run, text, build) {
    if (!genieReady()) return agentRunLocal(run, text);
    const t0 = Date.now(); const step = s => { run.steps.push({ at: Date.now() - t0, ...s }); }; const A = agentState(); let conv = agentChats.get(run.conversation_id) || null; let msg = text;
    const ctx = await connectedSystems().catch(() => []); const withCtx = m => `[Context from Risk Cloud: this customer has connected ${ctx.length ? ctx.join(', ') : 'no system yet'}. Any other system is not connected.]\n\n${m}`;
    const buildTool = async plan => { const built = await airoBuild(plan, t => step({ kind: 'airo', text: t }));
      if (built.error || !built.recipe) { step({ kind: 'error', text: built.error || 'Airo could not build the tool' }); run.text = `Airo could not build the tool: ${built.error || 'unknown error'}`; return null; }
      const s = read(); s.tools = { ...(s.tools || {}), [String(built.recipe)]: { name: built.name, at: new Date().toISOString(), request: text, by: ME.name } }; write(s);
      step({ kind: 'built', name: built.name, recipe_id: String(built.recipe), attached: built.attached }); logEvent(`Airo built the MCP tool "${built.name}" for the request "${text.slice(0, 80)}"`); run.built = built.name; return built.name; };
    try {
      let rounds = 4;
      if (build) { const names = []; for (const pl of build) { step({ kind: 'approved', name: pl.name }); const n = await buildTool(pl); if (!n) break; names.push(n); }
        if (names.length < build.length) rounds = 0; else msg = `The user approved, and ${names.length === 1 ? `the tool "${names[0]}" has been built: it is` : `the tools ${names.map(n => `"${n}"`).join(' and ')} have been built: they are`} now among your tools. Use ${names.length === 1 ? 'it' : 'them'} now to complete my request: ${text}`; }
      for (let round = 0; round < rounds; round++) {
        const since = Date.now() - 3000; const tools = await mcpTools(); const r = await genieChat(withCtx(msg), conv); conv = r.conversation_id; agentChats.set(run.conversation_id, conv);
        for (const name of r.skills) { const t = tools.find(x => x.title === name || x.name === name.replace(/ /g, '_')); if (!t) continue;
          for (const c of await skillCalls(t.recipe_id, since).catch(() => [])) { let rows = null;
            if (c.result.body) { try { const b = JSON.parse(c.result.body); const l = Array.isArray(b) ? b : b.result || b.value; rows = Array.isArray(l) ? l.length : null; } catch { rows = null; } }
            step({ kind: 'tool', name: t.title, system: t.system, parameters: c.parameters, rows, error: /^ERROR/.test(String(c.result.body || '')) ? String(c.result.body).slice(0, 240) : null, path: c.result.request_path || '' }); } }
        const reqs = (await skillCalls(A.request_tool, since).catch(() => [])).filter(q => q.parameters.tool_name);
        if (reqs.length) { const plans = []; const have = new Set(tools.map(x => x.title.toLowerCase()));
          for (const q of reqs) { const pr = q.parameters; let inputs = []; try { inputs = JSON.parse(pr.parameters_json || '[]'); } catch { inputs = []; }
            if (have.has(String(pr.tool_name).toLowerCase())) continue; have.add(String(pr.tool_name).toLowerCase());
            plans.push({ name: pr.tool_name, description: pr.description || pr.tool_name, system: String(pr.system || '').toLowerCase().replace(/[^a-z]/g, ''), path_template: pr.path_template, inputs });
            step({ kind: 'missing', name: pr.tool_name, system: pr.system, description: pr.description, path: pr.path_template }); }
          if (plans.length && settings().auto_build) {   // no approval step: Airo builds straight away, then the agent carries on
            const names = []; for (const pl of plans) { const n = await buildTool(pl); if (!n) break; names.push(n); }
            if (names.length < plans.length) break;
            msg = `${names.length === 1 ? `The tool "${names[0]}" has been built and is` : `The tools ${names.map(n => `"${n}"`).join(' and ')} have been built and are`} now among your tools. Use ${names.length === 1 ? 'it' : 'them'} now to complete my request: ${text}`; continue; }
          if (plans.length) {   // approval required: the run ends on a proposal and waits for the user
            agentPending.set(run.conversation_id, { plans, request: text }); run.proposals = plans; const sys = SYSN[plans[0].system] || plans[0].system;
            run.text = plans.length === 1 ? `None of my tools can read this from ${sys} yet. I can have Airo build **${plans[0].name}**, a read-only tool on your stored ${sys} connection. It takes about a minute, then I use it to finish your request. Shall I build it?`
              : `None of my tools can read this from ${sys} yet. I can have Airo build ${plans.length} read-only tools on your stored ${sys} connection: ${plans.map(x => `**${x.name}**`).join(' and ')}. It takes a minute or two, then I use them to finish your request. Shall I build them?`; break; } }
        const sch = await skillCall(A.schedule_pull, since).catch(() => null);
        if (sch) { const p = sch.parameters; try { step({ kind: 'saving', title: p.title, schedule: p.schedule, path: p.request_path });
            const pull = await savePull({ title: p.title, system: String(p.system || '').toLowerCase().replace(/[^a-z]/g, ''), path: p.request_path, records_path: p.records_path || '', columns: p.columns, schedule: String(p.schedule || '').toLowerCase(), control_test: p.control_test || '', request: text });
            run.pull = pull; step({ kind: 'saved', title: pull.title, recipe_id: pull.id, name: pull.name, schedule: SCHEDULES[pull.schedule].label, running: pull.running, start_error: pull.start_error || null });
            const ev = pull.running ? await runSaved(pull.id).catch(e => ({ status: 'failed', error: e.message })) : null; if (ev) { run.evidence = ev.id || null; step({ kind: 'evidence', id: ev.id, rows: ev.rows, file_name: ev.file_name, status: ev.status, error: ev.error, tasks: ev.tasks }); }
          } catch (e) { step({ kind: 'error', text: e.message }); } }
        run.text = r.reply; break;
      }
      if (!run.text) run.text = 'I could not finish this request.';
    } catch (e) { run.error = e.message; }
    run.elapsed_ms = Date.now() - t0; run.done = true;
    const st = read(); st.runs = [{ id: run.id, at: new Date().toISOString(), by: ME.name, request: text, answer: String(run.text || run.error || '').slice(0, 600), elapsed_ms: run.elapsed_ms, built: run.built || null, proposed: run.proposals ? run.proposals.map(x => x.name).join(', ') : null, evidence: run.evidence || null, pull: run.pull ? run.pull.title : null,
      tools: [...new Set(run.steps.filter(x => x.kind === 'tool').map(x => x.name))], failed: !!run.error }, ...(st.runs || [])].slice(0, 60); write(st);
  }

  // ── routes ──
  const fail = (res, e) => res.status(e.status || 502).json({ error: e.message });
  app.get('/api/poc/overview', async (_req, res) => { try { await syncAll(); const s = read(); const ev = evaluate(s); const conns = await connections().catch(() => ({}));
      const view = e => e && ({ ...e, requests: undefined });
      res.json({ me: ME, ready: !!(RECIPES.okta && RECIPES.servicenow && env.RUNTIME_API_URL), agent: genieReady() || !!ANTHROPIC.key, studio: (a => ({ genie: a.genie || null, mcp_id: a.mcp_id || null, mcp_url: a.mcp_url || null, folder: a.folder || null }))(agentState()), tools: await mcpTools().catch(() => []), agent_runs: (s.runs || []).slice(0, 25), settings: settings(), recipes: RECIPES, folders: FOLDERS, connections: conns, health: Object.fromEntries(health), tests: ev.tests, okta_rows: ev.okta_rows, sn_rows: ev.sn_rows, scorecard: scorecard(s, ev),
        latest: { okta: view(latest(s, 'okta')), servicenow: view(latest(s, 'servicenow')) }, last_run: { okta: view(lastRun(s, 'okta')), servicenow: view(lastRun(s, 'servicenow')) }, usage: usage(s),
        saved: Object.values(s.saved).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map(p => ({ ...p, schedule_label: SCHEDULES[p.schedule].label, schedule_text: SCHEDULES[p.schedule].text, last: view(s.evidence.find(e => e.pull_id === p.id)) || null })) });
    } catch (e) { fail(res, e); } });
  app.get('/api/poc/evidence', async (_req, res) => { await syncAll().catch(() => {}); res.json({ evidence: read().evidence.map(e => ({ ...e, requests: undefined })) }); });
  app.get('/api/poc/evidence/:id', (req, res) => { const e = read().evidence.find(x => x.job_id === req.params.id); if (!e) return res.status(404).json({ error: 'Unknown evidence' }); const csv = e.file_name ? evidenceCsv(e) : ''; res.json({ evidence: e, csv, table: csv ? parseCsv(csv) : null }); });
  app.get('/api/poc/evidence/:id/file', (req, res) => { const e = read().evidence.find(x => x.job_id === req.params.id); if (!e) return res.status(404).end(); const want = String(req.query.name || e.file_name);
    const stored = want === e.file_name ? e.file_name : ((e.attachments.find(a => a.file_name === want) || {}).stored_as); if (!stored) return res.status(404).end(); const p = path.join(EVDIR, e.dir, stored); if (!p.startsWith(EVDIR) || !fs.existsSync(p)) return res.status(404).end(); res.download(p, want); });
  app.post('/api/poc/collect/:kind', async (req, res) => { const kind = req.params.kind; if (!SYSTEMS[kind]) return res.status(404).json({ error: 'Unknown evidence' });
    try { const { job, detail } = await runCopy(RECIPES[kind]); const ev = await ingest(kind, RECIPES[kind], job, detail, { onDemand: true }); res.json({ evidence: ev && { ...ev, requests: undefined } }); } catch (e) { fail(res, e); } });
  app.post('/api/poc/runtime/okta-evidence', async (req, res) => { try { const n = Math.max(1, Math.min(200, Number((req.body || {}).page_size) || 3)); const r = await runtimeOktaEvidence(n); logEvent(`Okta evidence rebuilt with ${r.calls.length} runtime-defined calls (page size ${n}): ${r.matches_recipe ? 'identical to the recipe output' : 'compare with the recipe output'}`); res.json(r); } catch (e) { fail(res, e); } });
  app.post('/api/poc/runtime/request', async (req, res) => { const { system, path: p } = req.body || {}; if (!SYSTEMS[system] || !p) return res.status(400).json({ error: 'system and path are required' });
    const r = await rt(system, String(p).replace(/^\/+/, ''), `${ME.name} (API console)`); res.json({ ok: r.ok, ms: r.ms, attempts: r.attempts, items: r.items, next: r.next, rate_remaining: r.rate_remaining, error: r.error, body: r.ok ? String(r.body).slice(0, 20000) : null }); });
  app.get('/api/poc/requests', async (_req, res) => { await syncAll().catch(() => {}); const s = read();
    const fromJobs = s.evidence.flatMap(e => (e.requests || []).map(r => ({ at: e.at, source: 'recipe', recipe: e.title, job_id: e.job_id, recipe_id: e.recipe_id, on_demand: e.on_demand, ...r, loop_note: e.loops && e.loops.length ? 'Loops keep their last pass in the job report' : null })));
    res.json({ calls: s.calls.slice(0, 150), job_requests: fromJobs.slice(0, 150) }); });
  app.get('/api/poc/health', async (req, res) => { try { const out = {}; for (const k of Object.keys(SYSTEMS)) out[k] = await probe(k); res.json({ health: out, connections: await connections() }); } catch (e) { fail(res, e); } });
  app.post('/api/poc/health/:system', async (req, res) => { if (!SYSTEMS[req.params.system]) return res.status(404).end(); try { res.json({ health: await probe(req.params.system), connections: await connections() }); } catch (e) { fail(res, e); } });
  app.post('/api/poc/connect', async (req, res) => { const { system, connection_id, name, origin } = req.body || {}; const sys = SYSTEMS[system]; if (!sys) return res.status(400).json({ error: 'Unknown system' });
    try { if (!embedReady()) return res.status(409).json({ error: 'Embedding is not configured' }); let id = connection_id, created = false;
      if (!id) { const c = await wkFetch('/connections', { method: 'POST', body: JSON.stringify({ name: String(name || `${sys.name} (read-only service access)`).slice(0, 80), provider: sys.provider, shell_connection: true, folder_id: Number(FOLDERS.project) }) }); id = c.id; created = true; }
      res.json({ connection_id: String(id), created, url: widgetUrl(id, origin) }); } catch (e) { fail(res, e); } });
  app.post('/api/poc/connect/cancel', async (req, res) => { const { connection_id } = req.body || {}; try { const c = (await listConnections()).find(x => String(x.id) === String(connection_id)); if (c && !isAuthorized(c)) await wkFetch(`/connections/${connection_id}`, { method: 'DELETE' }).catch(() => {}); res.json({ ok: true }); } catch (e) { fail(res, e); } });
  // Switch the evidence and runtime recipes of a system to another stored connection (for example from API token to client credentials).
  app.post('/api/poc/bind', async (req, res) => { const { system, connection_id } = req.body || {}; const sys = SYSTEMS[system]; if (!sys || !connection_id) return res.status(400).json({ error: 'system and connection_id are required' });
    try { const c = (await listConnections()).find(x => String(x.id) === String(connection_id)); if (!c || c.provider !== sys.provider || !isAuthorized(c)) return res.status(409).json({ error: 'This connection is not authorized' });
      const ids = [RECIPES[system], RECIPES['rt_' + system], ...Object.values(read().saved).filter(p => p.system === system).map(p => p.id)].filter(Boolean); let n = 0;
      for (const rid of ids) { const r0 = await wkFetch(`/recipes/${rid}`).catch(() => null); if (!r0) continue; const r = r0.result || r0; const cfg = (typeof r.config === 'string' ? JSON.parse(r.config) : r.config).map(e => e.provider === sys.provider ? { ...e, account_id: Number(connection_id) } : e);
        await wkFetch(`/recipes/${rid}/stop`, { method: 'PUT' }).catch(() => {}); await wkFetch(`/recipes/${rid}`, { method: 'PUT', body: JSON.stringify({ recipe: { config: JSON.stringify(cfg) } }) });
        for (let i = 0; i < 5; i++) { const st = await wkFetch(`/recipes/${rid}/start`, { method: 'PUT' }).catch(() => ({ success: false })); if (st.success !== false) break; await sleep(3000); } n++; }
      const s = read(); s.bound[system] = String(connection_id); write(s); logEvent(`${sys.name} evidence now runs on connection "${c.name}"`); res.json({ ok: true, recipes: n });
    } catch (e) { fail(res, e); } });
  app.post('/api/poc/agent', async (req, res) => { const { conversation_id, approve, decline } = req.body || {}; let text = String((req.body || {}).text || '').trim(); if (!text && !approve && !decline) return res.status(400).json({ error: 'text required' }); if (!genieReady() && !ANTHROPIC.key) return res.status(503).json({ error: 'The assistant is not configured (run scripts/setup-agent.py)' });
    const run = { id: uuid(), conversation_id: conversation_id && agentChats.has(conversation_id) ? conversation_id : 'c-' + uuid(), engine: genieReady() ? 'agent-studio' : 'local', steps: [], done: false, text: '', started_at: Date.now() }; agentRuns.set(run.id, run);
    // A pending tool proposal is answered by the buttons or by a typed yes / no; any other message drops it.
    const pend = agentPending.get(run.conversation_id); let build = null; agentPending.delete(run.conversation_id);
    if (pend && (approve || /^(yes|yep|yeah|ok|okay|sure|go ahead|go|build|please|do it)\b/i.test(text))) { build = pend.plans; text = pend.request; }
    else if (pend && (decline || /^(no|nope|not now|cancel|skip|don.?t)\b/i.test(text))) { run.text = `Understood, I did not build ${pend.plans.map(x => x.name).join(' or ')}. I cannot collect this evidence without it; ask again whenever you want it built.`; run.done = true; run.elapsed_ms = 0; return res.json({ run_id: run.id, conversation_id: run.conversation_id }); }
    else if (!text) return res.status(409).json({ error: 'There is no tool proposal waiting. Send your request again.' });
    agentRun(run, text, build); res.json({ run_id: run.id, conversation_id: run.conversation_id, building: !!build }); });
  app.put('/api/poc/settings', (req, res) => { const s = read(); s.settings = { ...settings(), auto_build: !!(req.body || {}).auto_build }; write(s); res.json({ settings: s.settings }); });
  app.get('/api/poc/agent/:id', (req, res) => { const r = agentRuns.get(req.params.id); if (!r) return res.status(404).json({ error: 'Unknown run' }); res.json({ ...r, elapsed_ms: r.done ? r.elapsed_ms : Date.now() - r.started_at }); });
  // Remove a tool that Airo built at a user's request (recipe, MCP tool and agent skill go with it); the agent is restarted.
  app.delete('/api/poc/tools/:id', async (req, res) => { const id = req.params.id; try { const a = agentState(); if ([a.request_tool, a.schedule_pull, a.chat].map(String).includes(id)) return res.status(400).json({ error: 'This skill belongs to the assistant' });
      await wkFetch(`/recipes/${id}/stop`, { method: 'PUT' }).catch(() => {}); await wkFetch(`/recipes/${id}`, { method: 'DELETE' }).catch(e => { if (e.status !== 404) throw e; });
      const ws = async p => fetch(`https://www.workato.com/api/agentic/genies/${a.genie}/${p}`, { method: 'POST', headers: { Authorization: `Bearer ${env.WORKATO_WS_TOKEN}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
      await ws('stop'); await sleep(1500); await ws('start'); const s = read(); const t = (s.tools || {})[id]; if (s.tools) delete s.tools[id]; write(s); logEvent(`MCP tool "${t ? t.name : id}" removed`); res.json({ ok: true });
    } catch (e) { fail(res, e); } });
  app.post('/api/poc/saved/:id/run', async (req, res) => { try { const ev = await runSaved(req.params.id); res.json({ evidence: ev && { ...ev, requests: undefined } }); } catch (e) { fail(res, e); } });
  app.delete('/api/poc/saved/:id', async (req, res) => { const id = req.params.id; try { await wkFetch(`/recipes/${id}/stop`, { method: 'PUT' }).catch(() => {}); await wkFetch(`/recipes/${id}`, { method: 'DELETE' }).catch(e => { if (e.status !== 404) throw e; });
      const s = read(); const p = s.saved[id]; delete s.saved[id]; write(s); logEvent(`Saved evidence pull "${p ? p.title : id}" deleted`); res.json({ ok: true }); } catch (e) { fail(res, e); } });
};
