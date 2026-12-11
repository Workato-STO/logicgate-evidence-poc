#!/usr/bin/env python3
"""Render connector/logicgate_connector.rb from the template (embedding the applications and seed records of
data/seed.json), then create/update + release the "LogicGate Risk Cloud" custom connector in managed workspace 9400848
and create its connection (embedded demo tenant mode).
Usage: ./scripts/release-connector.py [--render-only] [--no-release]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
ROOT = wk.ROOT; seed = json.load(open(os.path.join(ROOT, 'data', 'seed.json')))
TITLE = 'LogicGate Risk Cloud'
js = json.dumps({'applications': seed['applications'], 'records': seed['records']}, separators=(',', ':')).replace('\\', '\\\\').replace("'", "\\'")
code = open(os.path.join(ROOT, 'connector', 'logicgate_connector.template.rb')).read().replace('__SEED__', js)
open(os.path.join(ROOT, 'connector', 'logicgate_connector.rb'), 'w').write(code); print('rendered', len(code), 'bytes, seed', len(js))
if '--render-only' in sys.argv: sys.exit()
MU = wk.MU; s = wk.load()
existing = wk.call('GET', MU + '/custom_connectors?per_page=100'); existing = existing if isinstance(existing, list) else existing.get('result', [])
mine = next((c for c in existing if c.get('title') == TITLE), None)
if mine:
    r = wk.call('PUT', f"{MU}/custom_connectors/{mine['id']}", {'code': code, 'title': TITLE}); cid = mine['id']; print('updated', cid, json.dumps(r)[:300])
else:
    r = wk.call('POST', MU + '/custom_connectors', {'name': TITLE, 'title': TITLE, 'code': code}); print('created', json.dumps(r)[:300])
    cid = (r.get('data') or r.get('result') or r).get('id') if isinstance(r, dict) else None
if cid and '--no-release' not in sys.argv:
    r = wk.call('POST', f"{MU}/custom_connectors/{cid}/release", {}); print('release', json.dumps(r)[:500])
if cid:
    st = wk.call('GET', f"{MU}/custom_connectors/{cid}"); st = st.get('data') or st.get('result') or st; print('state', json.dumps(st)[:300])
    s['connector'] = {'id': cid, 'name': st.get('name'), 'title': TITLE}; wk.save(s); wk.set_env('LOGICGATE_CONNECTOR_ID', str(cid))
    if st.get('name'): wk.set_env('LOGICGATE_PROVIDER', st['name'])
    # connection (embedded demo tenant: no base URL)
    conns = wk.res(wk.call('GET', MU + '/connections')) or []
    conn = next((c for c in conns if (c.get('provider') or c.get('application') or '').startswith('logic_gate')), None)
    if not conn and s.get('folders', {}).get('1. Connections'):
        conn = wk.call('POST', MU + '/connections', {'name': 'Risk Cloud (demo tenant)', 'provider': st['name'], 'folder_id': s['folders']['1. Connections'], 'input': {'api_key': 'demo'}})
        print('connection', json.dumps(conn)[:300])
    if conn and conn.get('id'): s['connection'] = {'id': conn['id'], 'status': conn.get('authorization_status')}; wk.save(s); wk.set_env('LOGICGATE_CONNECTION_ID', str(conn['id']))
