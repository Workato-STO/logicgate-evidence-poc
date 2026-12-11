#!/usr/bin/env python3
"""Job report of a recipe: ./scripts/jobs.py <recipe id> [n chars per line]  (latest job, each executed line with input/output)."""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
def latest(rid):
    j = wk.call('GET', f'{wk.MU}/recipes/{rid}/jobs?per_page=1'); items = j.get('items') or []
    return wk.call('GET', f"{wk.MU}/recipes/{rid}/jobs/{items[0]['id']}") if items else None
if __name__ == '__main__':
    d = latest(sys.argv[1]); n = int(sys.argv[2]) if len(sys.argv) > 2 else 300
    if not d: sys.exit('no job yet')
    print(d['id'], d.get('status'), d.get('started_at'), d.get('completed_at'), '|', (d.get('error_parts') or {}).get('message'))
    print('keys', [k for k in d if k not in ('lines',)])
    for l in d['lines']:
        o = l.get('output'); o = dict(o) if isinstance(o, dict) else o
        print(l['recipe_line_number'], l.get('adapter_name'), l.get('adapter_operation'), '| IN', json.dumps(l.get('input'))[:n], '| OUT', json.dumps(o)[:n], '| ERR', l.get('error'))
