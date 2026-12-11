#!/usr/bin/env python3
"""Build a missing MCP tool with Airo and deploy it to the LogicGate workspace 9400848.
  1. Airo MCP (parent workspace 2232127, the only place Airo runs): create the skill, declare its parameters, add one read-only
     custom action on the native Okta / ServiceNow connector with the path template, return the raw answer, push.
  2. Deploy: export the skill as a package, import it into folder "5. MCP tools and agent" of 9400848, bind the customer's stored
     connection, start it, attach it to the Risk Cloud MCP server and to the Agent Studio agent.
Reads the plan as JSON on stdin: {name, description, system: okta|servicenow, path_template ("table/incident?sysparm_query={{query}}…"),
inputs: [{name, hint, optional}]}. Prints one JSON line. Progress lines go to stderr as "STEP <text>"."""
import sys, os, json, re, time, uuid, urllib.request, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
S = wk.load(); P = S['poc']; A = P['agent']; MU = wk.MU
SYS = {'servicenow': {'provider': 'service_now', 'parent_conn': 19505673, 'conn': P['servicenow'], 'title': 'ServiceNow'}, 'okta': {'provider': 'okta', 'parent_conn': None, 'conn': P['okta'], 'title': 'Okta'},
       'salesforce': {'provider': 'salesforce', 'parent_conn': None, 'conn': int(os.environ.get('SALESFORCE_CONNECTION_ID', 22512623)), 'title': 'Salesforce'},
       'jira': {'provider': 'jira', 'parent_conn': None, 'conn': int(os.environ.get('JIRA_CONNECTION_ID', 22512659)), 'title': 'Jira'}}
def say(t): print('STEP ' + t, file=sys.stderr, flush=True)
RID = [None]
def fail(msg):
    if RID[0]: wk.call('DELETE', f'/recipes/{RID[0]}')   # leave no half-built draft in the parent
    print(json.dumps({'error': msg})); sys.exit(0)
plan = json.load(sys.stdin); s = SYS.get(plan.get('system'))
if not s: fail('Airo can build tools on the connected systems only: Okta, ServiceNow, Salesforce and Jira.')
tpl = str(plan.get('path_template') or '').lstrip('/'); inputs = [i for i in plan.get('inputs') or [] if i.get('name')]
names = [re.sub(r'[^a-z0-9_]', '_', i['name'].lower()) for i in inputs]
for ph in re.findall(r'\{\{\s*([a-zA-Z0-9_]+)\s*\}\}', tpl):
    if ph.lower() not in names: names.append(ph.lower()); inputs.append({'name': ph.lower(), 'hint': '', 'optional': False})
if not tpl or re.match(r'^https?:', tpl): fail('The tool needs a path relative to the API of the system.')
name = re.sub(r'[^A-Za-z0-9 ]', ' ', plan['name']).strip()[:60] or 'Evidence tool'
sid = 'lg-' + uuid.uuid4().hex[:10]; wk.airo_init()
def T(tool, args):
    r = wk.tool(tool, dict(args, session_id=sid))
    if r.startswith('ERROR'): fail(f'Airo ({tool}): ' + r[6:400])
    return r
fld = lambda n, opt=True, hint='': {"name": n, "type": "string", "optional": opt, "control_type": "text", "hint": hint}
say('Airo is creating the skill')
r = T('recipe_builder_init_skill', {'name': name, 'folder_id': str(P['airo_parent_folder']), 'description': ('Built by Airo for Risk Cloud: ' + plan['description'])[:250]})
rid = int(re.search(r'Recipe ID:\s*(\d+)', r).group(1)); RID[0] = rid
params = [fld(n, bool(i.get('optional')), str(i.get('hint') or '')[:200]) for n, i in zip(names, inputs)]
outs = [fld('body', True, 'Raw JSON answer of the system'), fld('request_path', True, 'Path that was called; pass it to Schedule evidence pull')]
T('recipe_builder_set_input_field', {'step': 1, 'fields': [{'path': 'requires_user_confirmation', 'value': False, 'mode': 'boolean'}, {'path': 'description', 'value': (plan['description'][:700] + f" SCOPE: this tool reads only the records named in its title ({name}). It cannot read any other kind of record or table: for anything else, call Request a new tool."), 'mode': 'plaintext'},
    {'path': 'parameters_schema_json', 'value': json.dumps(params), 'mode': 'json'}, {'path': 'result_schema_json', 'value': json.dumps(outs), 'mode': 'json'}]})
say(f"Airo is adding the read-only {s['title']} call")
T('recipe_builder_add_step', {'type': 'action', 'position': 2, 'parent': 1, 'connector': s['provider'], 'action': '__adhoc_http_action', 'comment': f"Read-only GET on the customer's stored {s['title']} connection"})
if s['parent_conn']: T('recipe_builder_select_connections', {'connections': {s['provider']: s['parent_conn']}})
T('recipe_builder_set_input_field', {'step': 2, 'fields': [{'path': 'mnemonic', 'value': name, 'mode': 'plaintext'}, {'path': 'verb', 'value': 'get', 'mode': 'plaintext'}]})
path = 'f"' + re.sub(r'\{\{\s*([a-zA-Z0-9_]+)\s*\}\}', lambda m: "{start_workflow_1['parameters']['" + m.group(1).lower() + "']}", tpl.replace('"', '').replace('\\', '')) + '"'
T('recipe_builder_set_input_field', {'step': 2, 'fields': [{'path': 'response_type', 'value': 'raw', 'mode': 'plaintext'}, {'path': 'path', 'value': path, 'mode': 'datapill' if '{' in path else 'plaintext'} if '{' in path else {'path': 'path', 'value': tpl, 'mode': 'plaintext'}]})
say('Airo is mapping the answer back to the agent')
T('recipe_builder_add_step', {'type': 'action', 'position': 3, 'parent': 1, 'connector': 'workato_skill', 'action': 'workflow_return_result', 'comment': 'Return the rows and the path that was called'})
wk.tool('recipe_builder_get_input_schema', {'step': 3, 'session_id': sid})
T('recipe_builder_set_input_field', {'step': 3, 'fields': [{'path': 'result', 'value': {'body': "__adhoc_http_action_2['body']", 'request_path': path if '{' in path else tpl}, 'mode': {'body': 'datapill', 'request_path': 'datapill' if '{' in path else 'plaintext'}}]})
T('recipe_builder_push', {})
# ── deploy to 9400848 ──
say('Deploying the tool to your workspace')
assets = wk.call('GET', f"/export_manifests/folder_assets?folder_id={P['airo_parent_folder']}")['result']['assets']
mine = [a for a in assets if (a['type'] == 'recipe' and a['id'] == rid) or (a['type'] == 'agentic_skill' and a.get('provider_id') == rid)]
for a in mine: a['checked'] = True
m = wk.call('POST', '/export_manifests', {'export_manifest': {'name': 'Airo ' + name + ' ' + time.strftime('%H%M%S'), 'assets': mine, 'folder_id': P['airo_parent_folder']}}); mid = (m.get('result') or m).get('id')
p = wk.call('POST', f'/packages/export/{mid}', {}); pid = p.get('id'); st = {}
for _ in range(60):
    st = wk.call('GET', f'/packages/{pid}')
    if st.get('status') in ('completed', 'failed'): break
    time.sleep(1.5)
if st.get('status') != 'completed': fail('The package export failed: ' + str(st.get('error'))[:200])
class NoAuthRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl): return urllib.request.Request(newurl)
with urllib.request.build_opener(NoAuthRedirect).open(urllib.request.Request(wk.API + f'/packages/{pid}/download', headers={'Authorization': 'Bearer ' + wk.TOKEN})) as r: z = r.read()
DST = A['folder']
try:
    with urllib.request.urlopen(urllib.request.Request(wk.API + f'{MU}/imports?folder_id={DST}&restart_recipes=false', data=z, method='POST', headers={'Authorization': 'Bearer ' + wk.TOKEN, 'Content-Type': 'application/octet-stream'})) as r: imp = json.loads(r.read())
except urllib.error.HTTPError as e: fail('The import into the workspace failed: ' + e.read().decode()[:300])
for _ in range(90):
    st = wk.call('GET', f"{MU}/imports/{imp['id']}")
    if st.get('status') in ('completed', 'failed'): break
    time.sleep(1.5)
if st.get('status') != 'completed': fail('The import into the workspace failed: ' + json.dumps(st)[:300])
child = (st.get('recipe_status') or [{}])[0].get('id')
if not child: fail('The deployed recipe was not found in the workspace')
say(f"Connecting it to your {s['title']} connection")
recs = wk.call('GET', f'{MU}/recipes?per_page=100&page=1&folder_id={DST}'); recs = recs.get('result') or recs.get('items') or []; rec = next((x for x in recs if x['id'] == child), None)
if not rec: fail('The deployed recipe could not be read back')
cfg = json.loads(rec['config']) if isinstance(rec.get('config'), str) else (rec.get('config') or [])
conn = int((json.load(open(os.path.join(wk.ROOT, 'data', 'poc.json'))).get('bound', {}) if os.path.exists(os.path.join(wk.ROOT, 'data', 'poc.json')) else {}).get(plan['system']) or s['conn'])
for c in cfg:
    if c.get('provider') == s['provider']: c['account_id'] = conn
# Retries: the source call is wrapped so a rate limit or a transient 5xx is retried 3 times before the agent is told.
code = json.loads(rec['code']) if isinstance(rec['code'], str) else rec['code']
if len(code.get('block', [])) == 2 and code['block'][0].get('name') == '__adhoc_http_action':
    get, ret = code['block']; cid = uuid.uuid4().hex[:4]; err = json.loads(json.dumps(ret)); err['as'] = 'return_error_' + cid; err['uuid'] = str(uuid.uuid4()); err['comment'] = 'Tell the agent what the system answered'
    err['input'] = {'result': {'body': f"ERROR from {s['title']}: " + "#{_dp('" + json.dumps({"pill_type": "output", "provider": "catch", "line": "catch_" + cid, "path": ["message"]}, separators=(',', ':')) + "')}", 'request_path': ''}}
    catch = {"number": 0, "keyword": "catch", "as": "catch_" + cid, "input": {"retry_interval": 3, "max_retry_count": 3}, "uuid": str(uuid.uuid4()), "skip": False, "comment": f"{s['title']} still refuses after 3 retries", "block": [err]}
    code['block'] = [{"number": 0, "keyword": "try", "as": "try_" + cid, "input": {}, "uuid": str(uuid.uuid4()), "skip": False, "block": [get, ret, catch]}]
    n = [0]
    def walk(x):
        x['number'] = n[0]; n[0] += 1
        for c in x.get('block', []): walk(c)
    walk(code)
wk.call('PUT', f'{MU}/recipes/{child}', {'recipe': {'code': json.dumps(code), 'config': json.dumps(cfg)}})
chk = {}
for _ in range(6):
    chk = wk.call('PUT', f'{MU}/recipes/{child}/start')
    if chk.get('success') is not False: break
    time.sleep(4)
if chk.get('success') is False: fail('Workato rejected the deployed tool: ' + json.dumps([chk.get('code_errors'), chk.get('config_errors')])[:300])
say('Adding it to the Risk Cloud MCP server and to the agent')
fa = wk.call('GET', f"{MU}/export_manifests/folder_assets?folder_id={DST}"); sk = next((a for a in (fa.get('result') or fa).get('assets', []) if a['type'] == 'agentic_skill' and a.get('provider_id') == child), None)
attached = assigned = False
if sk:
    r = wk.call('POST', f"{MU}/mcp_servers/{A['mcp_id']}/assign_tools", {'tools': [{'trigger_application': 'workato_skill', 'id': sk['handle']}]}); attached = 'error' not in r
    r = wk.ws('POST', f"/agentic/genies/{A['genie']}/assign_skills", {'skill_ids': [sk['handle']]}); assigned = 'error' not in r or 'already' in str(r).lower()
if assigned:   # a running agent only sees a new skill after a restart
    wk.ws('POST', f"/agentic/genies/{A['genie']}/stop", {}); time.sleep(1.5); wk.ws('POST', f"/agentic/genies/{A['genie']}/start", {})
wk.call('DELETE', f'/recipes/{rid}') if '--keep-source' not in sys.argv else None
print(json.dumps({'recipe': child, 'skill': sk and sk['handle'], 'attached': attached, 'assigned': assigned, 'name': rec.get('name'), 'system': plan['system'], 'path_template': tpl, 'inputs': names}))
