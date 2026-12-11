#!/usr/bin/env python3
"""Project "Risk Cloud Integration Hub" in managed workspace 9400848 with its numbered folders. Re-runnable; ids → scripts/state.json + .env."""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
MU = wk.MU; s = wk.load(); s.setdefault('folders', {})
PROJECT = 'Risk Cloud Integration Hub'
SUB = ['1. Connections', '2. Data pulls', '3. On-demand runs']
def folders(parent=None):
    r = wk.call('GET', f"{MU}/folders?per_page=100" + (f"&parent_id={parent}" if parent else '')); return wk.res(r) or []
top = {f['name']: f for f in folders()}
proj = top.get(PROJECT)
if not proj:
    proj = wk.call('POST', f"{MU}/folders", {'name': PROJECT}); proj = wk.res(proj) or proj; print('project', json.dumps(proj)[:300])
    top = {f['name']: f for f in folders()}; proj = top.get(PROJECT) or proj
pid = proj.get('folder_id') or proj.get('id'); s['project'] = {'id': proj.get('id'), 'folder_id': pid}
have = {f['name']: f for f in folders(pid)}
for name in SUB:
    f = have.get(name) or wk.res(wk.call('POST', f"{MU}/folders", {'name': name, 'parent_id': pid})); s['folders'][name] = f['id']; print(name, f['id'])
wk.save(s); wk.set_env('WORKATO_FOLDER_ID', str(s['folders']['1. Connections'])); wk.set_env('WORKATO_PROJECT_FOLDER_ID', str(pid)); wk.set_env('WORKATO_PULLS_FOLDER_ID', str(s['folders']['2. Data pulls'])); wk.set_env('WORKATO_RUNS_FOLDER_ID', str(s['folders']['3. On-demand runs']))
print('project folder', pid)
