#!/usr/bin/env python3
"""API Platform in 9400848: collection "Risk Cloud runtime API" with POST /okta/request and POST /servicenow/request on the
RT recipes, API client "Risk Cloud agent" + token access profile. Token → .env RUNTIME_API_TOKEN (never printed), base URL → RUNTIME_API_URL."""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
S = wk.load(); P = S['poc']; MU = wk.MU; PROJECT_ID = '18736233'
cols = wk.res(wk.call('GET', f'{MU}/api_collections')) or []
col = next((c for c in cols if c.get('name') == 'Risk Cloud runtime API'), None)
if not col:
    col = wk.call('POST', f'{MU}/api_collections', {'name': 'Risk Cloud runtime API', 'project_id': PROJECT_ID}); col = col.get('result') or col.get('data') or col; print('collection', json.dumps(col)[:400])
COL = col['id']; P['api_collection'] = {'id': COL, 'url': col.get('url')}
eps = wk.res(wk.call('GET', f'{MU}/api_endpoints?api_collection_id={COL}')) or []
for key, path, name in (('okta', 'okta/request', 'Okta runtime request'), ('servicenow', 'servicenow/request', 'ServiceNow runtime request')):
    rid = P['runtime'][key]; ep = next((e for e in eps if e.get('flow_id') == rid), None)
    if not ep:
        r = wk.call('POST', f'{MU}/api_collections/{COL}/api_endpoints', {'flow_id': rid, 'name': name, 'method': 'POST', 'path': path}); print('endpoint', json.dumps(r)[:300]); ep = r.get('result') or r.get('data') or r
    if ep.get('id') and not ep.get('active'): print('enable', json.dumps(wk.call('PUT', f"{MU}/api_endpoints/{ep['id']}/enable", {}))[:200])
    P.setdefault('endpoints', {})[key] = {'id': ep.get('id'), 'url': ep.get('url'), 'path': path}
clients = wk.res(wk.call('GET', f'{MU}/api_clients')) or []
cl = next((c for c in clients if c.get('name') == 'Risk Cloud agent'), None)
if not cl:
    cl = wk.call('POST', f'{MU}/api_clients', {'name': 'Risk Cloud agent', 'api_collection_ids': [COL]}); cl = cl.get('result') or cl.get('data') or cl; print('client', json.dumps(cl)[:300])
profs = wk.res(wk.call('GET', f"{MU}/api_clients/{cl['id']}/api_access_profiles")) or []
if isinstance(profs, dict) and profs.get('error'): profs = wk.res(wk.call('GET', f'{MU}/api_access_profiles')) or []
pr = next((x for x in profs if isinstance(x, dict) and str(x.get('api_client_id')) == str(cl['id'])), None); tok = None
if not pr:
    for path in (f"{MU}/api_clients/{cl['id']}/api_access_profiles", f'{MU}/api_access_profiles'):
        r = wk.call('POST', path, {'name': 'Risk Cloud agent (token)', 'api_client_id': str(cl['id']), 'api_collection_ids': [str(COL)], 'active': True, 'auth_type': 'token'})
        print('profile', path, json.dumps({k: v for k, v in r.items() if k not in ('secret', 'token', 'api_token', 'body')})[:300] if isinstance(r, dict) else r)
        if isinstance(r, dict) and 'error' not in r: pr = r.get('result') or r.get('data') or r; break
for k in ('secret', 'api_token', 'token'):
    if pr and pr.get(k): tok = pr[k]
P['api_client'] = cl['id']; P['api_access_profile'] = pr and pr.get('id'); wk.save(S)
eps = wk.res(wk.call('GET', f'{MU}/api_endpoints?api_collection_id={COL}')) or []
for e in eps: print('endpoint', e.get('id'), e.get('active'), e.get('url') or e.get('path'))
url = next((e.get('url') for e in eps if 'okta' in str(e.get('url'))), '') or ''
if url: wk.set_env('RUNTIME_API_URL', url.rsplit('/okta/request', 1)[0]); print('RUNTIME_API_URL', url.rsplit('/okta/request', 1)[0])
if tok: wk.set_env('RUNTIME_API_TOKEN', tok); print('token stored')
else: print('no new token (kept existing)' if os.environ.get('RUNTIME_API_TOKEN') else 'NO TOKEN')
