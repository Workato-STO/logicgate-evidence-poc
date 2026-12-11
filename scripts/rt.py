#!/usr/bin/env python3
"""Call the runtime API like LogicGate code would: ./scripts/rt.py okta 'users?limit=3'  (prints status, paging link, body)."""
import sys, os, json, urllib.request, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
def request(system, path):
    req = urllib.request.Request(f"{os.environ['RUNTIME_API_URL']}/{system}/request", data=json.dumps({'path': path, 'requested_by': 'rt.py'}).encode(), method='POST',
                                 headers={'API-TOKEN': os.environ['RUNTIME_API_TOKEN'], 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=120) as r: out = json.loads(r.read())
    except urllib.error.HTTPError as e: out = {'http': e.code, **json.loads(e.read() or b'{}')}
    try: out['json'] = json.loads(out.pop('body'))
    except Exception: pass
    return out
if __name__ == '__main__':
    o = request(sys.argv[1], sys.argv[2]); j = o.pop('json', None); print(json.dumps(o)[:600])
    if j is not None: print(json.dumps(j, indent=1)[:int(sys.argv[3]) if len(sys.argv) > 3 else 6000])
