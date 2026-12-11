'use strict';
/**
 * Risk Cloud Integration Hub — LogicGate Risk Cloud look-alike with Workato Embedded.
 *
 * One Express server:
 *   - /api/logicgate/*  mock Risk Cloud REST API (applications, workflows, records). The custom "LogicGate Risk Cloud"
 *                       connector in Workato embeds the same tenant, or calls this API through a public URL.
 *   - /api/*            broker for the Workato Embedded (OEM) API on managed workspace 9400848 (parent 2232127):
 *                       connect a source (embedded connection widget, native connector or universal HTTP connector),
 *                       create / start / stop / run data pulls (one scheduled recipe per pull), read their jobs.
 *   - /api/ai/plan      turns a sentence ("pull tickets from this Jira board once per day") into a data-pull plan.
 *   - /integration/*    full-embedding route (Workato redirects direct links here; the SPA frames it).
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { CATALOG, SCHEDULES } = require('./catalog');
const { clockSchema } = require('./clock');

try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

const app = express();
const PORT = Number(process.env.PORT) || 3042;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const WK = {
  dc: (process.env.WORKATO_DC || 'https://app.workato.com').replace(/\/$/, ''),
  token: process.env.WORKATO_API_TOKEN || '',
  customerId: process.env.WORKATO_CUSTOMER_ID || '9400848',
  folderId: process.env.WORKATO_FOLDER_ID || '',
  projectFolderId: process.env.WORKATO_PROJECT_FOLDER_ID || '',
  pullsFolderId: process.env.WORKATO_PULLS_FOLDER_ID || '',
  runsFolderId: process.env.WORKATO_RUNS_FOLDER_ID || '',
  connectorId: process.env.LOGICGATE_CONNECTOR_ID || '',
  lgProvider: process.env.LOGICGATE_PROVIDER || '',
  lgConnectionId: Number(process.env.LOGICGATE_CONNECTION_ID) || null,
};
const LIVE = !!WK.token;
const base = () => `${WK.dc}/api/managed_users/${encodeURIComponent(WK.customerId)}`;

// ── Fully Embedded direct links ──────────────────────────────────────────────
const EMBED = { vendorId: process.env.WORKATO_VENDOR_ID || '', origin: (process.env.WORKATO_EMBED_ORIGIN || `http://localhost:${PORT}`).replace(/\/$/, ''), keyDir: path.join(__dirname, 'keys') };
const privateKey = () => process.env.JWT_PRIVATE_KEY_B64 ? Buffer.from(process.env.JWT_PRIVATE_KEY_B64, 'base64').toString('utf8') : fs.readFileSync(path.join(EMBED.keyDir, 'jwt_private.pem'), 'utf8');
const b64u = s => Buffer.from(s).toString('base64url');
function mintEmbedToken(origin) {
  const iat = Math.floor(Date.now() / 1000);
  const payload = { sub: `${EMBED.vendorId}:${WK.customerId}`, iat, exp: iat + 300, jti: crypto.randomUUID(), origin: origin || EMBED.origin };
  const input = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify(payload))}`;
  return `${input}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(input), privateKey()))}`;
}
const embedReady = () => LIVE && !!EMBED.vendorId;
const widgetUrl = (id, origin) => `${WK.dc}/direct_link/embedded/connections/${encodeURIComponent(id)}?workato_dl_token=${encodeURIComponent(mintEmbedToken(origin))}`;

// ── Catalog helpers ──────────────────────────────────────────────────────────
const catById = id => CATALOG.find(c => c.id === id);
const scheduleById = id => SCHEDULES.find(s => s.id === id) || SCHEDULES[2];
const SEED = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'seed.json'), 'utf8'));
const ME = { name: 'Samy Toubal', email: 'samy.toubal@meridianfg.example', role: 'GRC Program Manager', org: SEED.tenant };

// ── Local store: sources on the HTTP connector, data pulls, runs, imported records, events ──
const STORE = path.join(__dirname, 'scenarios.json');
const readStore = () => { let s; try { s = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { s = {}; } return { events: [], http: {}, pulls: {}, runs: [], records: {}, ...s }; };
const writeStore = s => fs.writeFileSync(STORE, JSON.stringify(s, null, 2));
function logEvent(text) { const s = readStore(); s.events = [{ text: String(text), at: new Date().toISOString() }, ...(s.events || [])].slice(0, 60); writeStore(s); }

// ── Workato Embedded API ─────────────────────────────────────────────────────
async function wkFetch(suffix, opts = {}, attempt = 0) {
  const res = await fetch(`${base()}${suffix}`, { ...opts, headers: { Authorization: `Bearer ${WK.token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (res.status === 429 && attempt < 4) { await sleep(1500 * (attempt + 1)); return wkFetch(suffix, opts, attempt + 1); }
  const text = await res.text(); let body; try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!res.ok) { const err = new Error(`Workato API ${res.status}: ${text.slice(0, 300)}`); err.status = res.status; err.body = body; throw err; }
  return body;
}
async function listConnections() { if (!LIVE) return []; const r = await wkFetch('/connections'); return (r.result || r || []).map(c => ({ ...c, provider: c.provider || c.application })); }
const findConnection = async id => (await listConnections()).find(c => String(c.id) === String(id)) || null;
const isAuthorized = c => String(c && c.authorization_status || '').toLowerCase() === 'success';
async function listRecipes() {
  if (!LIVE) return [];
  const out = [];
  for (let page = 1; page < 10; page++) { const r = await wkFetch(`/recipes?per_page=100&page=${page}`); const items = r.items || r.result || []; out.push(...items); if (items.length < 100) break; }
  return out;
}

// ── Sources: one connection per native app, any number of connections on the HTTP connector ──
function sourcesFrom(conns, store) {
  const out = [];
  for (const c of conns) {
    const h = store.http[c.id];
    const cat = h ? catById(h.app_id) : CATALOG.find(x => x.kind === 'native' && x.provider === c.provider);
    if (!cat) continue;
    out.push({ id: String(c.id), app_id: cat.id, kind: cat.kind, name: h ? h.name : cat.name, connection: c.name, status: String(c.authorization_status || 'pending').toLowerCase(), endpoints: (h && h.endpoints) || [] });
  }
  return out;
}

// ── Data-pull recipes ────────────────────────────────────────────────────────
const pill = (provider, line, p) => `#{_dp('${JSON.stringify({ pill_type: 'output', provider, line, path: p })}')}`;
const fill = (tpl, params, limit, rawNames = []) => String(tpl || '').replace(/\{(\w+)\}/g, (_m, k) => k === 'limit' ? String(limit) : rawNames.includes(k) ? String(params[k] ?? '') : encodeURIComponent(String(params[k] ?? '')));
function resolveEndpoint(cat, body) {
  const custom = body.custom || null;
  const ep = custom ? { id: 'custom', name: custom.name || 'Custom endpoint', [cat.kind === 'native' ? 'path' : 'url']: custom.location, records_path: custom.records_path || '', key: custom.key || '', title: custom.title || '', status: custom.status || '', params: [] }
    : (cat.endpoints || []).find(e => e.id === body.endpoint_id);
  if (!ep) throw Object.assign(new Error('Unknown endpoint'), { status: 400 });
  const params = body.params || {};
  for (const p of ep.params || []) { if (params[p.name] == null || params[p.name] === '') { if (p.default) params[p.name] = p.default; else if (p.required) throw Object.assign(new Error(`${p.label} is required`), { status: 400 }); } }
  const limit = Math.max(1, Math.min(100, Number(body.limit) || 25));
  const raw = (ep.params || []).filter(p => p.raw).map(p => p.name);
  const location = fill(ep.path || ep.url, params, limit, raw);
  if (!location) throw Object.assign(new Error('Endpoint path or URL is required'), { status: 400 });
  if (cat.kind === 'generic' && !/^https?:\/\//i.test(location)) throw Object.assign(new Error('The endpoint must be a full https:// URL'), { status: 400 });
  return { ep, params, limit, location };
}
function buildRecipe(p, { onDemand } = {}) {
  const uuid = () => crypto.randomUUID();
  const provider = p.provider;
  const src = p.kind === 'native'
    ? { number: 1, provider, name: '__adhoc_http_action', as: 'pull', keyword: 'action', uuid: uuid(), skip: false, comment: `Call the ${p.endpoint_name} endpoint with the customer's ${p.source_name} credentials`,
        input: { mnemonic: `Pull ${p.endpoint_name}`.slice(0, 60), verb: 'get', response_type: 'raw', path: p.location, output: '[]' },
        extended_input_schema: [{ control_type: 'text', label: 'Path', name: 'path', optional: false, type: 'string' }, { control_type: 'select', default: 'json', extends_schema: true, label: 'Response type', name: 'response_type', optional: true, pick_list: [['JSON response', 'json'], ['Raw JSON Response', 'raw'], ['XML Response', 'xml2'], ['Raw response', 'text']], sticky: false, type: 'string' }],
        extended_output_schema: [{ label: 'Body', name: 'body', optional: true, type: 'string', control_type: 'text' }] }
    : { number: 1, provider: 'rest', name: 'make_request_v2', as: 'pull', keyword: 'action', uuid: uuid(), skip: false, comment: `Call the ${p.endpoint_name} endpoint through the universal HTTP connector`,
        input: { request_name: `Pull ${p.endpoint_name}`.slice(0, 60), request: { method: 'GET', content_type: 'application/json', url: p.location }, response: { output_type: 'json', expected_encoding: 'UTF-8', ignore_http_errors: 'false' } } };
  const imp = { number: 2, provider: WK.lgProvider, name: 'import_records', as: 'import', keyword: 'action', uuid: uuid(), skip: false, comment: `Upsert one ${p.workflow} record per row`,
    input: { application: p.application, workflow: p.workflow, source: p.source_name, payload: pill(src.provider, 'pull', ['body']), records_path: p.records_path || '', key_field: p.key || '', title_field: p.title || '', status_field: p.status || '', limit: String(p.limit) } };
  for (const k of ['records_path', 'key_field', 'title_field', 'status_field']) if (!imp.input[k]) delete imp.input[k];
  const sched = onDemand ? { time_unit: 'minutes', trigger_every: '60' } : scheduleById(p.schedule).input;
  const code = { number: 0, keyword: 'trigger', uuid: uuid(), skip: false, provider: 'clock', name: 'scheduled_event', as: 'schedule', input: sched, extended_input_schema: clockSchema(sched.time_unit), visible_config_fields: ['time_unit', 'trigger_every'], extended_output_schema: [], comment: onDemand ? 'On-demand run requested in Risk Cloud' : scheduleById(p.schedule).label, block: [src, imp] };
  const config = [{ keyword: 'application', name: 'clock', provider: 'clock', account_id: null }, { keyword: 'application', name: src.provider, provider: src.provider, account_id: Number(p.connection_id) }, { keyword: 'application', name: WK.lgProvider, provider: WK.lgProvider, account_id: WK.lgConnectionId }];
  return { code: JSON.stringify(code), config: JSON.stringify(config) };
}
const errText = e => (e.body && (e.body.message || (e.body.code_errors && JSON.stringify(e.body.code_errors)) || (e.body.errors && JSON.stringify(e.body.errors)))) || e.message;
async function createRecipe(name, description, built, folderId) {
  const r = await wkFetch('/recipes', { method: 'POST', body: JSON.stringify({ recipe: { name, description, code: built.code, config: built.config, folder_id: String(folderId) } }) });
  const id = (r.result || r).id; if (!id) throw new Error('Workato did not return a recipe id');
  return id;
}
async function startRecipe(id) { const r = await wkFetch(`/recipes/${id}/start`, { method: 'PUT' }); if (r && r.success === false) throw new Error('Workato refused to start the recipe: ' + JSON.stringify(r.code_errors || r.config_errors || r).slice(0, 300)); }

// A finished job of a pull recipe → run entry + upserted Risk Cloud records.
function ingestJob(store, pull, job, detail, onDemand) {
  if (store.runs.some(r => r.id === job.id)) return null;
  const line = ((detail && detail.lines) || []).find(l => l.adapter_operation === 'import_records');
  const out = (line && line.output) || {};
  const failed = (job.status || '') === 'failed' || !!job.is_error;
  const run = { id: job.id, pull_id: pull.id, pull: pull.name, source: pull.source_name, at: job.completed_at || job.started_at || new Date().toISOString(), status: failed ? 'failed' : 'succeeded', received: out.received || 0, imported: 0, created: 0, updated: 0, on_demand: !!onDemand,
    error: failed ? String((detail && detail.error_parts && detail.error_parts.message) || (job.error_parts && job.error_parts.message) || 'The run failed').slice(0, 400) : null };
  for (const rec of out.records || []) {
    const key = [rec.application, rec.workflow, rec.source, rec.external_id].join('|');
    const prev = store.records[key];
    store.records[key] = { ...rec, pull_id: pull.id, created_at: prev ? prev.created_at : run.at, updated_at: run.at };
    run.imported++; prev ? run.updated++ : run.created++;
  }
  store.runs = [run, ...store.runs].slice(0, 300);
  return run;
}
async function syncPull(pullId, recipeId, onDemand) {
  const jobs = await wkFetch(`/recipes/${recipeId}/jobs?per_page=10`); const items = (jobs.items || jobs.result || []).filter(j => j.completed_at).slice(0, 5);   // the API ignores per_page: keep the latest runs only
  let store = readStore(); const fresh = items.filter(j => !store.runs.some(r => r.id === j.id)); if (!fresh.length) return [];
  const details = []; for (const j of fresh) details.push(await wkFetch(`/recipes/${recipeId}/jobs/${j.id}`).catch(() => null));
  store = readStore(); const pull = store.pulls[pullId]; if (!pull) return [];
  const runs = fresh.map((j, i) => ingestJob(store, pull, j, details[i], onDemand)).filter(Boolean);
  writeStore(store); return runs;
}
let lastSyncAll = 0, syncing = false;
// Job history of the data pulls is read in the background, one recipe at a time: the answers are large and the
// overview must not wait for them.
function syncAll(recipes) {
  if (syncing || Date.now() - lastSyncAll < 60000) return; lastSyncAll = Date.now(); syncing = true;
  const store = readStore(); const live = new Set(recipes.map(r => String(r.id)));
  (async () => { for (const p of Object.values(store.pulls).filter(p => live.has(String(p.id)))) await syncPull(p.id, p.id).catch(() => []); })().finally(() => { syncing = false; });
}
function pullView(p, recipe, store) {
  const runs = store.runs.filter(r => r.pull_id === p.id); const ok = runs.filter(r => r.status === 'succeeded');
  return { ...p, running: !!(recipe && recipe.running), missing: !recipe, schedule_label: scheduleById(p.schedule).label, last_run: runs[0] || null, runs: runs.length, records: Object.values(store.records).filter(r => r.pull_id === p.id).length, last_success: ok[0] ? ok[0].at : null };
}

app.use(express.json({ limit: '2mb' }));
// ── sign-in for the hosted copy: when APP_USER and APP_PASSWORD are set, every page and API call needs a session ──
const AUTH = { user: process.env.APP_USER || '', pass: process.env.APP_PASSWORD || '', secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex') };
const signSession = v => crypto.createHmac('sha256', AUTH.secret).update(v).digest('base64url');
const sessionOk = req => { const c = /(?:^|;\s*)rc_session=([^;]+)/.exec(req.headers.cookie || ''); if (!c) return false; const [u, exp, sig] = decodeURIComponent(c[1]).split('.'); return !!sig && signSession(`${u}.${exp}`) === sig && Number(exp) > Date.now(); };
const loginPage = failed => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in · Risk Cloud</title>
<link href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(900px 500px at 80% -10%,#27409A 0,transparent 60%),#0B1430;font:15px/1.5 'Hanken Grotesk',system-ui,sans-serif;color:#0E1730;padding:20px}
form{background:#fff;border-radius:16px;padding:34px 32px 28px;width:380px;max-width:100%;box-shadow:0 30px 80px rgba(0,0,0,.4)}.b{display:flex;gap:12px;align-items:center;margin-bottom:22px}.b img{width:40px;height:40px;border-radius:10px;border:1px solid #DFE4EE}.b b{font-size:17px;display:block;line-height:1.2}.b small{color:#5E6A85;font-size:13px}
h1{font-size:22px;letter-spacing:-.02em;margin:0 0 4px}p{margin:0 0 20px;color:#5E6A85;font-size:14px}label{display:block;font-size:13px;font-weight:600;color:#5E6A85;margin-bottom:14px}
input{display:block;width:100%;margin-top:6px;border:1px solid #DFE4EE;border-radius:9px;padding:10px 12px;font:inherit;color:#0E1730;outline:none}input:focus{border-color:#2457F5;box-shadow:0 0 0 3px rgba(36,87,245,.14)}
button{width:100%;border:0;background:#2457F5;color:#fff;border-radius:9px;padding:11px;font:inherit;font-weight:600;cursor:pointer;margin-top:6px}button:hover{background:#1A45CC}.e{background:#FCE9E6;color:#931B11;border-radius:8px;padding:9px 12px;font-size:13.5px;margin-bottom:16px}.f{margin:18px 0 0;font-size:12.5px;text-align:center}</style></head>
<body><form method="post" action="/login"><div class="b"><img src="/assets/logos/riskcloud.png" alt=""><div><b>LogicGate</b><small>Risk Cloud · Evidence Collection PoC</small></div></div>
<h1>Sign in</h1><p>Demo environment hosted by Workato.</p>${failed ? '<div class="e">That user name or password is not right.</div>' : ''}
<label>User name<input name="username" autocomplete="username" autofocus required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button><p class="f">Access is limited to the PoC team.</p></form></body></html>`;
app.get('/healthz', (_req, res) => res.json({ ok: true }));
app.get('/logout', (_req, res) => { res.setHeader('Set-Cookie', 'rc_session=; Path=/; HttpOnly; Max-Age=0'); res.redirect(AUTH.user ? '/login' : '/'); });
if (AUTH.user && AUTH.pass) {
  const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
  const fails = new Map();   // ip → [count, first failure time]: 10 wrong tries lock that address for 15 minutes
  app.set('trust proxy', true);
  app.get('/login', (req, res) => sessionOk(req) ? res.redirect('/') : res.type('html').send(loginPage(req.query.e)));
  app.post('/login', express.urlencoded({ extended: false }), (req, res) => { const { username, password } = req.body || {}; const f = fails.get(req.ip) || [0, Date.now()]; if (Date.now() - f[1] > 15 * 60e3) { f[0] = 0; f[1] = Date.now(); }
    if (f[0] >= 10 || !same(username || '', AUTH.user) || !same(password || '', AUTH.pass)) { f[0]++; fails.set(req.ip, f); return setTimeout(() => res.redirect('/login?e=1'), 700); }
    fails.delete(req.ip); const v = `${b64u(AUTH.user)}.${Date.now() + 12 * 3600e3}`;
    res.setHeader('Set-Cookie', `rc_session=${encodeURIComponent(`${v}.${signSession(v)}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${req.secure ? '; Secure' : ''}`); res.redirect('/'); });
  app.use((req, res, next) => { if (sessionOk(req) || req.path === '/assets/logos/riskcloud.png') return next(); if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Your session ended. Sign in again.' }); res.redirect('/login'); });
}

// ── Mock Risk Cloud API ──────────────────────────────────────────────────────
const lg = express.Router();
const allRecords = () => [...Object.values(readStore().records), ...SEED.records];
lg.get('/ping', (_req, res) => res.json({ ok: true, product: 'LogicGate Risk Cloud (mock)', tenant: SEED.tenant }));
lg.get('/applications', (_req, res) => res.json({ applications: SEED.applications }));
lg.get('/records', (req, res) => { let rows = allRecords(); const q = req.query;
  if (q.application) rows = rows.filter(r => r.application === q.application); if (q.workflow) rows = rows.filter(r => r.workflow === q.workflow); if (q.source) rows = rows.filter(r => r.source === q.source);
  if (q.query) { const s = String(q.query).toLowerCase(); rows = rows.filter(r => [r.title, r.id, r.external_id, r.status].some(v => String(v || '').toLowerCase().includes(s))); }
  rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))); res.json({ count: rows.length, records: rows.slice(0, 500) }); });
lg.post('/records/import', (req, res) => { const b = req.body || {}; const store = readStore(); const at = new Date().toISOString();
  for (const rec of b.records || []) { const key = [rec.application, rec.workflow, rec.source, rec.external_id].join('|'); const prev = store.records[key]; store.records[key] = { ...rec, created_at: prev ? prev.created_at : at, updated_at: at }; }
  writeStore(store); res.json(b); });
app.use('/api/logicgate', lg);

// ── Overview ─────────────────────────────────────────────────────────────────
app.get('/api/overview', async (_req, res) => {
  try {
    const [conns, recipes] = await Promise.all([listConnections(), listRecipes()]);
    syncAll(recipes);
    const store = readStore(); const sources = sourcesFrom(conns, store);
    const byId = new Map(recipes.map(r => [String(r.id), r]));
    const pulls = Object.values(store.pulls).map(p => pullView(p, byId.get(String(p.id)), store)).filter(p => !p.missing).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const apps = CATALOG.map(c => { const mine = sources.filter(s => s.app_id === c.id); const ok = mine.filter(s => s.status === 'success');
      return { id: c.id, kind: c.kind, name: c.name, vendor: c.vendor, category: c.category, tagline: c.tagline, featured: !!c.featured, multi: !!c.multi, public: !!c.public, base: c.base || '', auth: c.auth || '', verified: !!c.verified,
        endpoints: (c.endpoints || []).map(e => ({ id: e.id, name: e.name, description: e.description, location: e.path || e.url, params: e.params || [], records_path: e.records_path, key: e.key, title: e.title, status: e.status, dest: e.dest })),
        sources: mine, connected: ok.length > 0, pulls: pulls.filter(p => p.app_id === c.id).length }; });
    const records = Object.values(store.records);
    res.json({ live: LIVE, workspace: WK.customerId, embed_ready: embedReady(), ai: ANTHROPIC.key ? 'claude' : 'rules', me: ME, tenant: SEED.tenant, apps, sources, pulls, schedules: SCHEDULES.map(s => ({ id: s.id, label: s.label })), applications: SEED.applications,
      stats: { sources: sources.filter(s => s.status === 'success').length, pulls: pulls.length, active: pulls.filter(p => p.running).length, records: records.length, runs: store.runs.length, failed: store.runs.filter(r => r.status === 'failed').length },
      runs: store.runs.slice(0, 40), events: store.events, project_folder: WK.projectFolderId, pulls_folder: WK.pullsFolderId, connector_id: WK.connectorId });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});
app.get('/api/records', (req, res) => { let rows = allRecords(); const q = req.query;
  if (q.application) rows = rows.filter(r => r.application === q.application); if (q.workflow) rows = rows.filter(r => r.workflow === q.workflow); if (q.source) rows = rows.filter(r => r.source === q.source); if (q.pull) rows = rows.filter(r => String(r.pull_id) === String(q.pull));
  rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  res.json({ count: rows.length, sources: [...new Set(allRecords().map(r => r.source))].sort(), records: rows.slice(0, 400) }); });

// ── Connect a source: shell connection + embedded widget ─────────────────────
app.post('/api/apps/:id/begin', async (req, res) => {
  const cat = catById(req.params.id); if (!cat) return res.status(404).json({ error: 'Unknown source' });
  const { name, source_id, origin } = req.body || {};
  try {
    if (!embedReady()) return res.status(409).json({ error: 'Embedding is not configured (Workato token or vendor ID missing)' });
    const conns = await listConnections(); const store = readStore(); let shell = null, created = false;
    if (source_id) shell = conns.find(c => String(c.id) === String(source_id));                                   // manage an existing source
    else if (cat.kind === 'native') shell = conns.find(c => c.provider === cat.provider && !isAuthorized(c)) || conns.find(c => c.provider === cat.provider);
    else if (!cat.multi) shell = conns.find(c => store.http[c.id] && store.http[c.id].app_id === cat.id);
    if (!shell) {
      const label = String(name || cat.name).trim().slice(0, 80) || cat.name;
      shell = await wkFetch('/connections', { method: 'POST', body: JSON.stringify({ name: cat.kind === 'generic' ? `${label} (HTTP)` : cat.name, provider: cat.provider, shell_connection: true, folder_id: Number(WK.folderId) }) }); created = true;
      if (cat.kind === 'generic') { const st = readStore(); st.http[shell.id] = { app_id: cat.id, name: label, endpoints: [] }; writeStore(st); }
    }
    res.json({ mode: 'widget', connection_id: shell.id, created, url: widgetUrl(shell.id, origin) });
  } catch (e) { const msg = /Custom OAuth profile is required/i.test(e.message) ? `${cat.name} needs a custom OAuth profile in the integration workspace before it can be connected.` : e.message; res.status(e.status || 502).json({ error: msg }); }
});
app.get('/api/connections/:id/status', async (req, res) => { try { const c = await findConnection(req.params.id); res.json(c ? { status: String(c.authorization_status || 'pending').toLowerCase(), error: c.authorization_error || null } : { status: 'missing' }); } catch (e) { res.status(e.status || 502).json({ error: e.message }); } });
app.post('/api/apps/:id/confirm', async (req, res) => { const cat = catById(req.params.id);
  try { const c = await findConnection((req.body || {}).connection_id); if (!isAuthorized(c)) return res.status(409).json({ error: (c && c.authorization_error) || 'Connection is not authorized yet' });
    const h = readStore().http[c.id]; logEvent(`${h ? h.name : cat.name} connected`); res.json({ ok: true, source_id: String(c.id) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); } });
app.post('/api/apps/:id/cancel', async (req, res) => { const { connection_id, created } = req.body || {};
  try { if (connection_id && created) { const c = await findConnection(connection_id); if (c && !isAuthorized(c)) { await wkFetch(`/connections/${connection_id}`, { method: 'DELETE' }).catch(() => {}); const st = readStore(); delete st.http[connection_id]; writeStore(st); } } res.json({ ok: true }); }
  catch (e) { res.status(e.status || 502).json({ error: e.message }); } });
app.post('/api/sources/:id/disconnect', async (req, res) => { const id = req.params.id;
  try { const store = readStore(); const mine = Object.values(store.pulls).filter(p => String(p.connection_id) === String(id)); const h = store.http[id]; const c = await findConnection(id);
    for (const p of mine) { await wkFetch(`/recipes/${p.id}/stop`, { method: 'PUT' }).catch(() => {}); await wkFetch(`/recipes/${p.id}`, { method: 'DELETE' }).catch(() => {}); }
    await wkFetch(`/connections/${id}`, { method: 'DELETE' });
    const st = readStore(); for (const p of mine) delete st.pulls[p.id]; delete st.http[id]; writeStore(st);
    logEvent(`${h ? h.name : (c && c.name) || 'Source'} disconnected${mine.length ? ` (${mine.length} data pull${mine.length === 1 ? '' : 's'} removed)` : ''}`); res.json({ ok: true, removed: mine.length });
  } catch (e) { res.status(e.status || 502).json({ error: errText(e) }); } });

// ── Data pulls ───────────────────────────────────────────────────────────────
async function createPull(body) {
  const conn = await findConnection(body.source_id); if (!isAuthorized(conn)) throw Object.assign(new Error('Connect this source first'), { status: 409 });
  const store = readStore(); const h = store.http[conn.id];
  const cat = h ? catById(h.app_id) : CATALOG.find(x => x.kind === 'native' && x.provider === conn.provider); if (!cat) throw Object.assign(new Error('This connection is not a Risk Cloud source'), { status: 400 });
  const { ep, params, limit, location } = resolveEndpoint(cat, body);
  const appDef = SEED.applications.find(a => a.name === body.application) || SEED.applications.find(a => a.name === (ep.dest || [])[0]) || SEED.applications[0];
  const wf = appDef.workflows.find(w => w.name === body.workflow) || appDef.workflows.find(w => w.name === (ep.dest || [])[1]) || appDef.workflows[0];
  const sourceName = h ? h.name : cat.name;
  const p = { app_id: cat.id, kind: cat.kind, provider: cat.provider, connection_id: conn.id, source_name: sourceName, endpoint_id: ep.id, endpoint_name: ep.name, location, params, limit, records_path: ep.records_path, key: ep.key, title: ep.title, status: ep.status,
    schedule: scheduleById(body.schedule).id, application: appDef.name, workflow: wf.name, origin: body.origin === 'ai' ? 'ai' : 'ui', prompt: body.prompt || null, created_at: new Date().toISOString(), created_by: ME.name };
  p.name = `${sourceName}: ${ep.name} → ${wf.name}`;
  const description = `Risk Cloud data pull. ${scheduleById(p.schedule).label}: ${ep.name} from ${sourceName} into ${appDef.name} / ${wf.name}.${p.prompt ? ` Requested in the assistant: "${String(p.prompt).slice(0, 200)}"` : ''}`;
  const id = await createRecipe(`${p.name} (${scheduleById(p.schedule).label.toLowerCase()})`, description, buildRecipe(p), WK.pullsFolderId);
  p.id = String(id);
  const st = readStore(); st.pulls[p.id] = p;
  if (h && body.custom && !(st.http[conn.id].endpoints || []).some(e => e.location === body.custom.location)) st.http[conn.id].endpoints = [...(st.http[conn.id].endpoints || []), { ...body.custom }];
  writeStore(st);
  try { await startRecipe(id); } catch (e) { logEvent(`${p.name} was created but could not be started: ${e.message}`); throw Object.assign(new Error(e.message), { status: 502, pull_id: p.id }); }
  logEvent(`Data pull "${p.name}" created${p.origin === 'ai' ? ' by the assistant' : ''} (${scheduleById(p.schedule).label.toLowerCase()})`);
  return p;
}
app.post('/api/pulls', async (req, res) => { try { const b = req.body || {}; const list = Array.isArray(b.pulls) ? b.pulls : [b]; const out = [];
    for (const item of list) out.push(await createPull(item)); res.json({ pulls: out }); }
  catch (e) { res.status(e.status || 502).json({ error: errText(e) }); } });
app.get('/api/pulls/:id', async (req, res) => { try { const id = req.params.id; let store = readStore(); if (!store.pulls[id]) return res.status(404).json({ error: 'Unknown data pull' });
    const fresh = await syncPull(id, id).catch(() => []); store = readStore(); const recipe = await wkFetch(`/recipes/${id}`).then(r => r.result || r).catch(() => null);
    res.json({ pull: pullView(store.pulls[id], recipe, store), fresh: fresh.length, runs: store.runs.filter(r => r.pull_id === id).slice(0, 25), records: Object.values(store.records).filter(r => r.pull_id === id).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, 100) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); } });
app.put('/api/pulls/:id/state', async (req, res) => { const { enabled } = req.body || {}; const p = readStore().pulls[req.params.id];
  try { if (enabled) await startRecipe(req.params.id); else await wkFetch(`/recipes/${req.params.id}/stop`, { method: 'PUT' }); logEvent(`${p ? p.name : 'Data pull'} turned ${enabled ? 'on' : 'off'}`); res.json({ id: req.params.id, running: !!enabled }); }
  catch (e) { res.status(e.status || 502).json({ error: errText(e) }); } });
app.delete('/api/pulls/:id', async (req, res) => { const id = req.params.id;
  try { await wkFetch(`/recipes/${id}/stop`, { method: 'PUT' }).catch(() => {}); await wkFetch(`/recipes/${id}`, { method: 'DELETE' }).catch(e => { if (e.status !== 404) throw e; });
    const st = readStore(); const p = st.pulls[id]; delete st.pulls[id]; writeStore(st); logEvent(`Data pull "${p ? p.name : id}" deleted`); res.json({ ok: true });
  } catch (e) { res.status(e.status || 502).json({ error: errText(e) }); } });
// Run now: the Workato scheduler keeps its own clock, so an on-demand run is a short-lived copy of the pull that fires at
// once; its job is read back into the pull's history and the copy is removed.
app.post('/api/pulls/:id/run', async (req, res) => { const p = readStore().pulls[req.params.id]; if (!p) return res.status(404).json({ error: 'Unknown data pull' });
  let tmp = null;
  try { tmp = await createRecipe(`${p.name} (on-demand run ${new Date().toISOString().slice(11, 19)})`, `On-demand run of data pull ${p.id}, removed when it completes.`, buildRecipe(p, { onDemand: true }), WK.runsFolderId || WK.pullsFolderId);
    await startRecipe(tmp); let runs = [];
    for (let i = 0; i < 30 && !runs.length; i++) { await sleep(2000); runs = await syncPull(p.id, tmp, true).catch(() => []); }
    if (!runs.length) throw new Error('The run did not finish in time; check Automation Studio');
    logEvent(`${p.name}: on-demand run ${runs[0].status}${runs[0].status === 'succeeded' ? `, ${runs[0].imported} record${runs[0].imported === 1 ? '' : 's'}` : ''}`); res.json({ run: runs[0] });
  } catch (e) { res.status(e.status || 502).json({ error: errText(e) }); }
  finally { if (tmp) { await wkFetch(`/recipes/${tmp}/stop`, { method: 'PUT' }).catch(() => {}); await wkFetch(`/recipes/${tmp}`, { method: 'DELETE' }).catch(() => {}); } } });

// ── Assistant: sentence → data-pull plan ─────────────────────────────────────
const ANTHROPIC = { key: process.env.ANTHROPIC_API_KEY || '', model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5' };
const PLAN_TOOL = { name: 'propose_data_pull', description: 'Show the user a data-pull plan they can create with one click. Call it as soon as the source system, the data and the schedule are clear; leave a parameter out (and list it in missing) rather than inventing its value.',
  input_schema: { type: 'object', required: ['app_id', 'schedule', 'summary'], properties: {
    app_id: { type: 'string', description: 'id of the source in the catalog; "custom" for a system that is not in the catalog' },
    source_name: { type: 'string', description: 'Name of the system when app_id is custom, e.g. "Archer"' },
    endpoint_id: { type: 'string', description: 'id of one of the source\'s endpoints. Omit to use custom_endpoint.' },
    custom_endpoint: { type: 'object', description: 'Only when no catalog endpoint fits', properties: { name: { type: 'string' }, location: { type: 'string', description: 'Path relative to the connector base for native sources, full https URL for HTTP sources' }, records_path: { type: 'string', description: 'Dotted path of the list in the JSON answer, blank when unsure' }, key: { type: 'string', description: 'Field name of the unique ID inside one row, blank when unsure' }, title: { type: 'string', description: 'Field name of the row title, blank when unsure' }, status: { type: 'string', description: 'Field name of the row status, blank when unsure' } } },
    params: { type: 'object', description: 'Values of the endpoint parameters, by parameter name', additionalProperties: { type: 'string' } },
    schedule: { type: 'string', enum: SCHEDULES.map(s => s.id) },
    application: { type: 'string' }, workflow: { type: 'string' },
    limit: { type: 'integer', description: 'Rows per run, 1-100 (default 25)' },
    missing: { type: 'array', items: { type: 'string' }, description: 'Names of required parameters the user still has to fill in' },
    summary: { type: 'string', description: 'One sentence describing the pull in plain words' } } } };
const AI_CHATS = new Map();
function aiCatalog(sources) {
  return CATALOG.map(c => ({ id: c.id, name: c.name, connector: c.kind === 'native' ? 'native Workato connector' : 'universal HTTP connector (any credential type)', connected: sources.some(s => s.app_id === c.id && s.status === 'success'), connected_as: sources.filter(s => s.app_id === c.id && s.status === 'success').map(s => s.name),
    endpoints: (c.endpoints || []).map(e => ({ id: e.id, name: e.name, description: e.description, params: (e.params || []).map(p => ({ name: p.name, label: p.label, required: !!p.required, hint: p.hint, default: p.default })), default_destination: e.dest })) }));
}
async function aiPlan({ conversationId, text, sources }) {
  const cid = conversationId && AI_CHATS.has(conversationId) ? conversationId : 'c-' + crypto.randomUUID();
  const msgs = AI_CHATS.get(cid) || []; msgs.push({ role: 'user', content: text });
  const system = `You are the Risk Cloud Integration Assistant inside LogicGate Risk Cloud. You turn a request written in plain words into a scheduled data pull that brings data from a third-party system into a Risk Cloud workflow. The signed-in user is ${ME.name}, ${ME.role} at ${ME.org}. Today is ${new Date().toISOString().slice(0, 10)}.

Source catalog (JSON): ${JSON.stringify(aiCatalog(sources))}
Risk Cloud applications and workflows (JSON): ${JSON.stringify(SEED.applications.map(a => ({ application: a.name, workflows: a.workflows.map(w => w.name) })))}
Schedules: ${SCHEDULES.map(s => `${s.id} = ${s.label}`).join('; ')}.

Rules:
- Call propose_data_pull as soon as you know the source and the kind of data. Default schedule is daily, default destination is the endpoint's default_destination unless the user names a workflow.
- "Tickets", "issues" or "cards" on a Jira board are the issues of the board's project: use endpoint issues with params.project = the board or project key the user gave. If they did not give one, still call the tool and put "project" in missing.
- A system that is not in the catalog is reached with app_id "custom" on the universal HTTP connector: set source_name, and a custom_endpoint with your best knowledge of that product's REST URL, records_path and field paths; say that the user will enter the credentials next.
- Never ask for credentials or tokens in the chat: credentials are entered in the secure connection window.
- Keep the text reply to one or two short sentences. No markdown tables. If the request has nothing to do with bringing data into Risk Cloud, say what you can do instead.`;
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': ANTHROPIC.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: ANTHROPIC.model, max_tokens: 1200, system, tools: [PLAN_TOOL], messages: msgs }) });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`Assistant error ${r.status}: ${(j.error && j.error.message) || ''}`), { status: 502 });
  msgs.push({ role: 'assistant', content: j.content });
  const call = j.content.find(c => c.type === 'tool_use');
  if (call) msgs.push({ role: 'user', content: j.content.filter(c => c.type === 'tool_use').map(c => ({ type: 'tool_result', tool_use_id: c.id, content: 'The plan is displayed to the user as a card with a Create button. Wait for their next message.' })) });
  AI_CHATS.set(cid, msgs);
  return { conversation_id: cid, text: j.content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim(), plan: call ? call.input : null, engine: 'claude' };
}
// No model key: keyword matching over the catalog, enough for the scripted prompts.
function rulesPlan(text) {
  const t = text.toLowerCase(); const cat = CATALOG.find(c => c.id !== 'custom' && (t.includes(c.name.toLowerCase()) || t.includes(c.id))) || null;
  if (!cat) return { text: 'Tell me which system to pull from (for example Jira, ServiceNow, Okta) and what data you need.', plan: null };
  const ep = cat.endpoints.find(e => e.name.toLowerCase().split(/\W+/).some(w => w.length > 3 && t.includes(w.replace(/s$/, '')))) || (/(ticket|issue|card)/.test(t) && cat.endpoints.find(e => /issue|ticket|incident/i.test(e.name))) || cat.endpoints[0];
  const schedule = /15 ?min/.test(t) ? '15min' : /hour/.test(t) ? 'hourly' : /week/.test(t) ? 'weekly' : 'daily';
  const params = {}; const m = text.match(/\b(?:board|project)\s+["']?([A-Za-z][A-Za-z0-9_-]{1,20})["']?/i); if (m && (ep.params || []).some(p => p.name === 'project')) params.project = m[1].toUpperCase();
  const missing = (ep.params || []).filter(p => p.required && !p.default && !params[p.name]).map(p => p.name);
  return { text: `Here is a plan to pull ${ep.name.toLowerCase()} from ${cat.name}.`, plan: { app_id: cat.id, endpoint_id: ep.id, params, schedule, application: ep.dest[0], workflow: ep.dest[1], missing, summary: `${scheduleById(schedule).label}, pull ${ep.name.toLowerCase()} from ${cat.name} into ${ep.dest[1]}.` } };
}
// Model output → a plan the UI can render and post back to /api/pulls unchanged.
function normalizePlan(plan, sources) {
  if (!plan) return null;
  const cat = catById(plan.app_id) || catById('custom'); const ep = (cat.endpoints || []).find(e => e.id === plan.endpoint_id) || null; const custom = !ep ? (plan.custom_endpoint || {}) : null;
  const dest = (ep && ep.dest) || []; const appDef = SEED.applications.find(a => a.name === plan.application) || SEED.applications.find(a => a.name === dest[0]) || SEED.applications[0];
  const wf = appDef.workflows.find(w => w.name === plan.workflow) || appDef.workflows.find(w => w.name === dest[1]) || appDef.workflows[0];
  const params = { ...(plan.params || {}) }; const defs = ep ? (ep.params || []) : [];
  const mine = sources.filter(s => s.app_id === cat.id && s.status === 'success'); const name = cat.id === 'custom' ? (plan.source_name || 'Custom API') : cat.name;
  const src = cat.id === 'custom' ? mine.find(s => s.name.toLowerCase() === name.toLowerCase()) : mine[0];
  return { app_id: cat.id, kind: cat.kind, source_name: name, source_id: src ? src.id : null, endpoint_id: ep ? ep.id : null, endpoint_name: ep ? ep.name : (custom.name || 'Custom endpoint'),
    custom: custom ? { name: custom.name || 'Custom endpoint', location: custom.location || '', records_path: custom.records_path || '', key: custom.key || '', title: custom.title || '', status: custom.status || '' } : null,
    params: defs.map(p => ({ name: p.name, label: p.label, hint: p.hint || '', required: !!p.required, value: params[p.name] != null ? String(params[p.name]) : (p.default || '') })),
    schedule: scheduleById(plan.schedule).id, schedule_label: scheduleById(plan.schedule).label, application: appDef.name, workflow: wf.name, limit: Math.max(1, Math.min(100, Number(plan.limit) || 25)), summary: plan.summary || '', auth: cat.auth || '' };
}
app.post('/api/ai/plan', async (req, res) => { const { text, conversation_id } = req.body || {}; if (!text) return res.status(400).json({ error: 'text required' });
  try { const sources = sourcesFrom(await listConnections(), readStore());
    const r = ANTHROPIC.key ? await aiPlan({ conversationId: conversation_id, text, sources }) : { conversation_id: conversation_id || 'rules', engine: 'rules', ...rulesPlan(text) };
    res.json({ conversation_id: r.conversation_id, engine: r.engine, text: r.text, plan: normalizePlan(r.plan, sources) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); } });

// ── Embedding ────────────────────────────────────────────────────────────────
app.post('/api/embed/link', (req, res) => { const { path: p, origin } = req.body || {}; if (!p || !String(p).startsWith('/')) return res.status(400).json({ error: 'path required' }); if (!embedReady()) return res.status(409).json({ error: 'Embedding is not configured' });
  res.json({ url: `${WK.dc}/direct_link?workato_dl_path=${encodeURIComponent(p)}&workato_dl_token=${encodeURIComponent(mintEmbedToken(origin))}` }); });
async function syncEmbedGates() {
  if (!LIVE) return;
  try { const u = await wkFetch(''); const list = String(u.frame_ancestors || '').split(/[\s,]+/).filter(Boolean);
    // A local copy never takes the origin away from a hosted one: it only adds itself to the allowed frame ancestors.
    const local = /^http:\/\/localhost/.test(EMBED.origin); const origin = local && u.origin_url && !/^http:\/\/localhost/.test(u.origin_url) ? u.origin_url : EMBED.origin;
    if (list.includes(EMBED.origin) && u.full_embedding && u.origin_url === origin) return;
    if (!list.includes(EMBED.origin)) list.push(EMBED.origin);
    await wkFetch('', { method: 'PUT', body: JSON.stringify({ frame_ancestors: list.join(','), full_embedding: true, origin_url: origin }) }); console.log(`[logicgate] embedding gates set for ${WK.customerId}: ${list.join(' ')}`);
  } catch (e) { console.warn(`[logicgate] could not sync embedding gates: ${e.message}`); }
}
app.get(/^\/integration(\/.*)?$/, (req, res) => {
  const qs = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : ''); qs.delete('v');
  const wkPath = (req.params[0] || '/recipes') + (qs.toString() ? '?' + qs.toString() : '');
  const url = `${WK.dc}/direct_link?workato_dl_path=${encodeURIComponent(wkPath)}&workato_dl_token=${encodeURIComponent(mintEmbedToken(EMBED.origin))}`;
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>Risk Cloud · Automation Studio</title><style>html,body{margin:0;height:100%;background:#fff}iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><iframe id="wk" allow="clipboard-read; clipboard-write"></iframe><script>document.getElementById('wk').src = ${JSON.stringify(url)} + location.hash;
window.addEventListener('message', e => { let m = e.data; if (typeof m === 'string') { try { m = JSON.parse(m); } catch { return; } } if (m && m.wk && m.type === 'navigation' && m.payload && m.payload.path) history.replaceState(null, '', '/integration' + m.payload.path); });</script></body></html>`);
});

// ── Evidence Collection PoC (Okta + ServiceNow evidence, runtime calls, evidence agent, connection health) ──
require('./poc')(app, { WK, wkFetch, sleep, logEvent, ANTHROPIC, ME, widgetUrl, embedReady, listConnections, isAuthorized });

app.get(['/.env', '/scenarios.json', '/server.js', '/catalog.js', '/poc.js'], (_req, res) => res.status(404).end());
app.use(['/keys', '/scripts', '/scratch', '/connector', '/node_modules', '/data', '/wel', '/Dockerfile', '/deploy.sh', '/entrypoint.sh', '/server.log', '/package.json', '/server.js', '/poc.js', '/catalog.js', '/clock.js', '/scenarios.json'], (_req, res) => res.status(404).end());
app.use(express.static(__dirname, { index: 'index.html', dotfiles: 'ignore' }));
app.listen(PORT, () => { console.log(`[logicgate] Risk Cloud Integration Hub on http://localhost:${PORT} (${LIVE ? 'LIVE' : 'DEMO'}, workspace ${WK.customerId}, assistant ${ANTHROPIC.key ? ANTHROPIC.model : 'rules'})`); syncEmbedGates(); });
