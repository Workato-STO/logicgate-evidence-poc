#!/usr/bin/env python3
"""On-demand run of a scheduled recipe: a short-lived copy (same steps, scheduler set to fire at once) in "4. On-demand runs",
removed after its job. ./scripts/run-now.py <recipe id> [chars]  → prints the job lines."""
import sys, os, json, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk, jobs
def run(rid, wait=180):
    MU = wk.MU; S = wk.load(); r = wk.call('GET', f'{MU}/recipes/{rid}'); r = r.get('result', r); code = json.loads(r['code']); code['input'] = {"time_unit": "minutes", "trigger_every": "60"}
    code['extended_input_schema'] = []; code.pop('dynamicPickListSelection', None)
    cfg = r['config'] if isinstance(r['config'], str) else json.dumps(r['config'])
    c = wk.call('POST', f'{MU}/recipes', {'recipe': {'name': r['name'] + ' (on-demand run)', 'code': json.dumps(code), 'config': cfg, 'folder_id': str(S['poc']['folders']['4. On-demand runs'])}})
    tmp = (c.get('result') or c).get('id'); d = None
    try:
        st = {}
        for i in range(6):
            st = wk.call('PUT', f'{MU}/recipes/{tmp}/start')
            if st.get('success'): break
            time.sleep(4)
        if not st.get('success'): return {'start_error': st}
        for i in range(wait // 3):
            time.sleep(3); j = wk.call('GET', f'{MU}/recipes/{tmp}/jobs?per_page=1'); items = j.get('items') or []
            if items and items[0].get('completed_at'): d = wk.call('GET', f"{MU}/recipes/{tmp}/jobs/{items[0]['id']}"); break
    finally:
        wk.call('PUT', f'{MU}/recipes/{tmp}/stop'); wk.call('DELETE', f'{MU}/recipes/{tmp}')
    return d
if __name__ == '__main__':
    d = run(sys.argv[1]); n = int(sys.argv[2]) if len(sys.argv) > 2 else 200
    if not d or 'lines' not in d: sys.exit(json.dumps(d)[:800])
    print(d['id'], d.get('status'), (d.get('error_parts') or {}).get('message'))
    for l in d['lines']: print(l['recipe_line_number'], l.get('adapter_name'), l.get('adapter_operation'), '| OUT', json.dumps(l.get('output'))[:n], '| ERR', (l.get('error') or '')[:200])
