#!/usr/bin/env python3
"""WEL scratch runner: ./scripts/welt.py '<code>' ['<json input s>'] — one-off recipe (scheduler → WEL eval), prints the output, deletes it."""
import sys, os, json, time, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk, rb
from wel_lib import wel_step, field
def run(code, s='', outputs=None, quiet=False):
    S = wk.load(); MU = wk.MU
    w = wel_step('probe', code, [field('s')], {'s': s}, outputs or [field('out')], 'probe')
    t = {"number": 0, "keyword": "trigger", "uuid": str(uuid.uuid4()), "skip": False, "provider": "clock", "name": "scheduled_event", "as": "schedule", "input": {"time_unit": "minutes", "trigger_every": "60"}, "extended_input_schema": [], "extended_output_schema": [], "block": [w]}
    r = wk.call('POST', MU + '/recipes', {'recipe': {'name': 'WEL probe ' + uuid.uuid4().hex[:5], 'code': json.dumps(rb.renumber(t)), 'config': json.dumps([rb.app('clock'), rb.app('workato_expression_language')]), 'folder_id': str(S['poc']['folders']['4. On-demand runs'])}})
    rid = (r.get('result') or r).get('id'); st = wk.call('PUT', f'{MU}/recipes/{rid}/start'); out = None
    if st.get('success'):
        for i in range(15):
            time.sleep(2); j = wk.call('GET', f'{MU}/recipes/{rid}/jobs?per_page=1'); items = j.get('items') or []
            if items and items[0].get('completed_at'):
                d = wk.call('GET', f"{MU}/recipes/{rid}/jobs/{items[0]['id']}"); l = d['lines'][-1]; out = l.get('output') if d.get('status') != 'failed' else {'ERROR': (d.get('error_parts') or {}).get('message')}; break
    else: out = {'START_ERROR': st}
    wk.call('PUT', f'{MU}/recipes/{rid}/stop'); wk.call('DELETE', f'{MU}/recipes/{rid}')
    if not quiet: print(json.dumps(out)[:1500])
    return out
if __name__ == '__main__': run(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else '')
