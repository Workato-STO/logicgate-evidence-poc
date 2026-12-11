#!/usr/bin/env python3
"""Folders of the Evidence Collection PoC inside Samy's project "LogicGate <> Workato: Evidence Collection POC" (36471891,
where the Okta and ServiceNow connections live) + the LogicGate connection id. Re-runnable; ids → scripts/state.json + .env."""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
MU = wk.MU; s = wk.load(); poc = s.setdefault('poc', {}); PROJECT = 36471891
SUB = ['1. Evidence collection', '2. Runtime API (agent-defined calls)', '3. Collect anything (saved pulls)', '4. On-demand runs']
have = {f['name']: f for f in (wk.res(wk.call('GET', f"{MU}/folders?per_page=100&parent_id={PROJECT}")) or [])}
poc['project'] = PROJECT; poc.setdefault('folders', {})
for name in SUB:
    f = have.get(name) or wk.res(wk.call('POST', f"{MU}/folders", {'name': name, 'parent_id': PROJECT})); poc['folders'][name] = f['id']; print(name, f['id'])
conns = wk.res(wk.call('GET', MU + '/connections')) or []
for key, prov in (('okta', 'okta'), ('servicenow', 'service_now')):
    c = next(c for c in conns if (c.get('provider') or c.get('application')) == prov and c.get('folder_id') == PROJECT); poc[key] = c['id']; print(key, c['id'], c['name'], c.get('authorization_status'))
wk.save(s)
wk.set_env('POC_PROJECT_FOLDER_ID', str(PROJECT)); wk.set_env('POC_EVIDENCE_FOLDER_ID', str(poc['folders'][SUB[0]])); wk.set_env('POC_RUNTIME_FOLDER_ID', str(poc['folders'][SUB[1]]))
wk.set_env('POC_SAVED_FOLDER_ID', str(poc['folders'][SUB[2]])); wk.set_env('POC_RUNS_FOLDER_ID', str(poc['folders'][SUB[3]]))
wk.set_env('OKTA_CONNECTION_ID', str(poc['okta'])); wk.set_env('SERVICENOW_CONNECTION_ID', str(poc['servicenow']))
