#!/usr/bin/env python3
"""Agent Studio + MCP in workspace 9400848 (project "LogicGate <> Workato: Evidence Collection POC"):
  folder "5. MCP tools and agent", MCP server "Risk Cloud Evidence" (+ client token in .env MCP_TOKEN), the two control skills
  ("Request a new tool", "Schedule evidence pull"), the genie "Risk Cloud AI Assistant" and the chat endpoint POST …/agent/chat.
Evidence tools themselves are built by Airo (scripts/airo_build.py). Re-runnable. Usage: ./scripts/setup-agent.py [--tools]"""
import sys, os, json, copy, uuid, time, subprocess
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk, rb
S = wk.load(); P = S['poc']; A = P.setdefault('agent', {}); MU = wk.MU
# folder
have = {f['name']: f for f in (wk.res(wk.call('GET', f"{MU}/folders?per_page=100&parent_id={P['project']}")) or [])}
f = have.get('5. MCP tools and agent') or wk.res(wk.call('POST', f"{MU}/folders", {'name': '5. MCP tools and agent', 'parent_id': P['project']})); A['folder'] = f['id']; wk.save(S)
# MCP server + token
srv = {x['name']: x for x in (wk.res(wk.call('GET', f"{MU}/mcp_servers?per_page=50")) or [])}.get('Risk Cloud Evidence')
if not srv:
    srv = wk.res(wk.call('POST', f"{MU}/mcp_servers", {'name': 'Risk Cloud Evidence', 'folder_id': A['folder'], 'description': 'Read-only evidence tools on the customer\'s connected systems (Okta, ServiceNow) for LogicGate Risk Cloud and its AI agents. New tools are added by Airo when a request needs a record type that has no tool yet.'})); print('mcp server', json.dumps(srv)[:300])
A['mcp_id'] = srv['id']; A['mcp_url'] = srv.get('mcp_url') or A.get('mcp_url'); wk.save(S)
if not os.environ.get('MCP_TOKEN'):
    t = wk.call('POST', f"{MU}/mcp_servers/{srv['id']}/tokens", {'name': 'risk-cloud-app'}); tok = (wk.res(t) or {}).get('plain_token') or t.get('plain_token')
    if tok: wk.set_env('MCP_TOKEN', tok); print('mcp token stored')
    else: print('token error', json.dumps(t)[:300])
d = wk.call('GET', f"{MU}/mcp_servers/{srv['id']}"); d = d.get('data') or d; A['mcp_url'] = d.get('mcp_url') or A.get('mcp_url'); wk.save(S); wk.set_env('MCP_URL', str(A['mcp_url'])); print('mcp', A['mcp_id'], A['mcp_url'])
# control skills (the app reads their job input and does the work: Airo build, scheduled recipe)
TPL = json.load(open(os.path.join(rb.HERE, 'tpl_airo_skill.json')))
fld = lambda n, opt, hint: {"name": n, "type": "string", "optional": opt, "control_type": "text", "hint": hint}
def control_skill(name, description, params, result):
    t = {k: copy.deepcopy(v) for k, v in TPL.items() if k != 'block'}; t['as'] = 'start_workflow_' + rb.sfx(); t['uuid'] = str(uuid.uuid4())
    t['input'] = {"requires_user_confirmation": "false", "description": description, "parameters_schema_json": json.dumps(params), "result_schema_json": json.dumps([fld(k, True, '') for k in result])}
    t['extended_output_schema'] = [{"label": "Parameters", "type": "object", "name": "parameters", "extends_schema": False, "properties": [{"control_type": "text", "label": p['name'], "type": "string", "name": p['name'], "optional": p['optional'], "extends_schema": False, "hint": p['hint']} for p in params]}]
    props = [{"control_type": "text", "label": k, "type": "string", "name": k, "optional": True, "extends_schema": False, "hint": ""} for k in result]
    ret = rb.step('workato_skill', 'workflow_return_result', {"result": result}, 'Acknowledge: the Risk Cloud application carries the request out', visible_config_fields=["result"] + [f"result.{k}" for k in result],
                  extended_input_schema=[{"label": "Response", "type": "object", "name": "result", "extends_schema": False, "properties": props}], extended_output_schema=[{"label": "Response", "type": "object", "name": "result", "extends_schema": False, "properties": props}])
    t['block'] = [ret]
    return rb.upsert(name, description[:250], rb.renumber(t), [rb.app('workato_skill')], A['folder'])
A['request_tool'] = control_skill('Request a new tool', 'Record that an evidence tool is missing. Use it only when none of your tools reads the kind of record the user asks for, once per missing tool. Airo then builds the tool, right away or after the user approves. Then tell the user which tool is needed and stop.',
    [fld('tool_name', False, 'Name after the records it reads, e.g. Search ServiceNow incidents'), fld('description', False, 'What the tool returns and how to filter it, in two sentences'), fld('system', False, 'servicenow, okta, salesforce or jira'),
     fld('path_template', False, 'API path with {{parameter}} placeholders, e.g. table/incident?sysparm_query={{query}}&sysparm_limit={{limit}}&sysparm_display_value=true&sysparm_fields={{fields}}'),
     fld('parameters_json', False, 'JSON array of the placeholders: [{"name":"query","hint":"..."}]')],
    {"status": "recorded", "message": "The request is recorded. Tell the user in one sentence which tool is needed and stop: you will be told when the tool is ready."})
A['schedule_pull'] = control_skill('Schedule evidence pull', 'Save an evidence request so it is collected again on a schedule and delivered to Risk Cloud as a CSV file. Use it after an evidence tool returned the right rows.',
    [fld('title', False, 'Short name of the evidence, e.g. P1 incidents open for more than 7 days'), fld('system', False, 'servicenow or okta'), fld('request_path', False, 'The request_path returned by the evidence tool, with its limit raised to 1000'),
     fld('records_path', True, 'Where the list is in the JSON answer: result for ServiceNow, blank for Okta'), fld('columns', False, 'Comma-separated field names to write, in order'),
     fld('schedule', False, 'daily, weekly, monthly or quarterly'), fld('control_test', True, 'Control test the evidence supports, if the user named one')],
    {"status": "scheduled", "message": "The request is saved and its first run is being collected now."})
wk.save(S)
def handles():
    fa = wk.call('GET', f"{MU}/export_manifests/folder_assets?folder_id={A['folder']}"); return {a['provider_id']: a['handle'] for a in (fa.get('result') or fa).get('assets', []) if a['type'] == 'agentic_skill'}
H = handles(); print('skills', H)
# genie
INSTR = open(os.path.join(rb.HERE, 'genie-instructions.txt')).read()
if not A.get('genie'):
    g = wk.ws('POST', '/agentic/genies', {'name': 'Risk Cloud AI Assistant', 'description': 'Collects evidence from the customer\'s Okta and ServiceNow through read-only tools, asks Airo for a new tool when none exists, and schedules recurring evidence pulls.', 'folder_id': A['folder']})
    print('genie', json.dumps(g)[:300]); A['genie'] = (g.get('data') or g).get('id'); wk.save(S)
print('instructions', json.dumps(wk.ws('PUT', f"/agentic/genies/{A['genie']}", {'instructions': INSTR}))[:160])
print('assign', json.dumps(wk.ws('POST', f"/agentic/genies/{A['genie']}/assign_skills", {'skill_ids': [H[A['request_tool']], H[A['schedule_pull']]]}))[:200])
print('start', json.dumps(wk.ws('POST', f"/agentic/genies/{A['genie']}/start", {}))[:200])
wk.set_env('GENIE_HANDLE', str(A['genie']))
# chat endpoint: API trigger → Assign task to genie → answer
code = json.load(open(os.path.join(rb.HERE, 'tpl_genie_chat.json'))); code['comment'] = 'Risk Cloud posts each chat message of the user here'
a = code['block'][0]; a['input']['genie_handle'] = A['genie']; a['comment'] = 'The Agent Studio agent works on the request with its tools'; code['block'][1]['comment'] = 'Answer, conversation ID and the tools it used'
A['chat'] = rb.upsert('Risk Cloud AI Assistant | Chat (API)', 'Chat endpoint of the Risk Cloud AI Assistant: the Risk Cloud application posts a message, the Agent Studio agent answers using its tools and keeps the conversation.', rb.renumber(code), [rb.app('workato_api_platform'), rb.app('workato_genie')], A['folder'])
COL = P['api_collection']['id']; eps = wk.res(wk.call('GET', f'{MU}/api_endpoints?api_collection_id={COL}')) or []; ep = next((e for e in eps if e.get('flow_id') == A['chat']), None)
if not ep: ep = wk.call('POST', f'{MU}/api_collections/{COL}/api_endpoints', {'flow_id': A['chat'], 'name': 'Agent chat', 'method': 'POST', 'path': 'agent/chat'}); ep = ep.get('result') or ep.get('data') or ep; print('endpoint', json.dumps(ep)[:200])
if ep.get('id') and not ep.get('active'): print('enable', json.dumps(wk.call('PUT', f"{MU}/api_endpoints/{ep['id']}/enable", {}))[:120])
print('chat start', wk.call('PUT', f"{MU}/recipes/{A['chat']}/start")); wk.save(S)
# base evidence tools, built with the same Airo pipeline
if '--tools' in sys.argv:
    BASE = [{'name': 'Search ServiceNow change requests', 'system': 'servicenow', 'description': 'Reads ServiceNow CHANGE REQUESTS only (table change_request) that match an encoded query, with display values. Returns the raw JSON (list under result) and the request path.',
             'path_template': 'table/change_request?sysparm_query={{query}}&sysparm_limit={{limit}}&sysparm_display_value=true&sysparm_fields={{fields}}',
             'inputs': [{'name': 'query', 'hint': 'ServiceNow encoded query, e.g. state=3^type=emergency'}, {'name': 'limit', 'hint': 'Maximum rows, e.g. 20'}, {'name': 'fields', 'hint': 'Comma-separated field names, e.g. number,type,state,requested_by,closed_at'}]},
            {'name': 'List Okta users', 'system': 'okta', 'description': 'Reads Okta USERS only, matching a search expression, in any status (including deprovisioned). Returns the raw JSON list and the request path.',
             'path_template': 'users?search={{search}}&limit={{limit}}', 'inputs': [{'name': 'search', 'hint': 'Okta search expression, e.g. status eq "ACTIVE" (use status pr for every user)'}, {'name': 'limit', 'hint': 'Maximum rows, up to 200'}]}]
    tools = A.setdefault('tools', {})
    for b in BASE:
        if b['name'] in tools: continue
        r = subprocess.run([sys.executable, os.path.join(rb.HERE, 'airo_build.py')], input=json.dumps(b), capture_output=True, text=True); print(r.stderr.strip()); print(r.stdout.strip()[:400])
        out = json.loads(r.stdout.strip().splitlines()[-1]); S = wk.load(); A = S['poc']['agent']
        if out.get('recipe'): A.setdefault('tools', {})[b['name']] = out; wk.save(S)
