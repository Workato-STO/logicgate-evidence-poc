#!/usr/bin/env python3
"""Talk to the Agent Studio agent through its chat endpoint: ./scripts/chat.py "<text>" [conversation id]   |   ./scripts/chat.py --tools (MCP tools/list)"""
import sys, os, json, time, urllib.request, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk
E = dict(l.strip().split('=', 1) for l in open(os.path.join(wk.ROOT, '.env')) if '=' in l)
def chat(text, conv=None):
    body = {'text': text}
    if conv: body['conversation_id'] = conv
    req = urllib.request.Request(E['RUNTIME_API_URL'] + '/agent/chat', data=json.dumps(body).encode(), method='POST', headers={'API-TOKEN': E['RUNTIME_API_TOKEN'], 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=300) as r: return json.loads(r.read().decode())
    except urllib.error.HTTPError as e: return {'error': e.code, 'body': e.read().decode()[:800]}
def mcp(method, params=None):
    req = urllib.request.Request(E['MCP_URL'] + '/?wkt_token=' + E['MCP_TOKEN'], data=json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or {}}).encode(), headers={'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream'})
    try:
        with urllib.request.urlopen(req, timeout=180) as f: t = f.read().decode()
    except urllib.error.HTTPError as e: return {'http': e.code, 'body': e.read().decode()[:400]}
    return json.loads(t) if t.lstrip().startswith('{') else [json.loads(l[5:]) for l in t.splitlines() if l.startswith('data:')][-1]
if __name__ == '__main__':
    t0 = time.time()
    if sys.argv[1] == '--tools': print(json.dumps([(t['name'], list((t.get('inputSchema') or {}).get('properties', {}))) for t in mcp('tools/list').get('result', {}).get('tools', [])], indent=1))
    elif sys.argv[1] == '--call': print(json.dumps(mcp('tools/call', {'name': sys.argv[2], 'arguments': json.loads(sys.argv[3])}))[:1500])
    else: print(json.dumps(chat(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None), indent=1)[:3000])
    print('seconds', round(time.time() - t0, 1))
