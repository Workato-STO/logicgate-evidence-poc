#!/usr/bin/env python3
"""Ask the evidence agent of the running app: ./scripts/agent-test.py "<request>"  (prints the live trace and the answer)."""
import sys, json, time, urllib.request
def call(path, body=None):
    req = urllib.request.Request('http://localhost:' + __import__('os').environ.get('APP_PORT', '3042') + path, data=json.dumps(body).encode() if body else None, method='POST' if body else 'GET', headers={'content-type': 'application/json'})
    return json.load(urllib.request.urlopen(req, timeout=60))
r = call('/api/poc/agent', {'text': sys.argv[1]}); seen = 0
while True:
    time.sleep(3); d = call('/api/poc/agent/' + r['run_id'])
    for s in d['steps'][seen:]: print(f"{s['at']/1000:6.1f}s {s['kind']:8}", json.dumps({k: v for k, v in s.items() if k not in ('at', 'kind')})[:400])
    seen = len(d['steps'])
    if d['done']: break
print('elapsed', d['elapsed_ms'], 'error', d.get('error')); print('ANSWER:', d['text'])
