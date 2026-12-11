"""Shared Developer-API + Airo MCP helpers for parent 2232127 (token from ../.env). Managed workspace 9400848 "Logicgate"."""
import json, os, sys, itertools, urllib.request, urllib.error
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
for line in open(os.path.join(ROOT, '.env')):
    if '=' in line and not line.startswith('#'):
        k, v = line.rstrip('\n').split('=', 1); os.environ.setdefault(k, v)
DC = os.environ.get('WORKATO_DC', 'https://app.workato.com').rstrip('/')
TOKEN = os.environ['WORKATO_API_TOKEN']
API = DC + '/api'
MU = '/managed_users/' + os.environ.get('WORKATO_CUSTOMER_ID', '9400848')
STATE = os.path.join(ROOT, 'scripts', 'state.json')
def load(): return json.load(open(STATE)) if os.path.exists(STATE) else {}
def save(d): json.dump(d, open(STATE, 'w'), indent=1)
def res(x):
    if isinstance(x, dict):
        for k in ('result', 'data', 'items'):
            if k in x: return x[k]
    return x
def call(method, path, body=None, raw=False):
    url = path if path.startswith('http') else API + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, method=method, data=data, headers={'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            t = r.read(); return t.decode() if raw else (json.loads(t) if t else {})
    except urllib.error.HTTPError as e:
        return {'error': e.code, 'body': e.read().decode()[:1500]}
def set_env(key, value):
    """Add/replace KEY=value in ../.env (mode 600). Never prints the value."""
    p = os.path.join(ROOT, '.env'); lines = [l for l in open(p).read().split('\n') if l and not l.startswith(key + '=')]
    lines.append(f'{key}={value}'); fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f: f.write('\n'.join(lines) + '\n')
# ── Airo MCP (parent account: recipe builder, genie tools) ──
_ids = itertools.count(1); _session = {}
def rpc(method, params=None):
    body = {"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params or {}}
    req = urllib.request.Request(DC + '/airo_mcp', data=json.dumps(body).encode(), method='POST')
    req.add_header('Authorization', 'Bearer ' + TOKEN); req.add_header('Content-Type', 'application/json'); req.add_header('Accept', 'application/json, text/event-stream')
    if 'sid' in _session: req.add_header('Mcp-Session-Id', _session['sid'])
    with urllib.request.urlopen(req, timeout=300) as r:
        sid = r.headers.get('Mcp-Session-Id')
        if sid: _session['sid'] = sid
        txt = r.read().decode()
    if txt.lstrip().startswith('event:') or '\ndata:' in txt or txt.startswith('data:'):
        txt = [l[5:].strip() for l in txt.splitlines() if l.startswith('data:')][-1]
    return json.loads(txt) if txt.strip() else {}
def airo_init(): rpc('initialize', {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "logicgate-hub", "version": "1"}})
def tool(name, args):
    r = rpc('tools/call', {"name": name, "arguments": args})
    if 'error' in r: return 'ERROR ' + json.dumps(r['error'])
    out = '\n'.join(c.get('text', '') for c in r['result'].get('content', []))
    return ('ERROR ' if r['result'].get('isError') else '') + out
if __name__ == '__main__':
    if sys.argv[1] == 'api': print(json.dumps(call(sys.argv[2], sys.argv[3], json.loads(sys.argv[4]) if len(sys.argv) > 4 else None), indent=1)[:8000])
    else:
        airo_init()
        if sys.argv[1] == 'list':
            for t in rpc('tools/list')['result']['tools']: print(t['name'])
        else: print(tool(sys.argv[1], json.loads(sys.argv[2] if len(sys.argv) > 2 else '{}')))
# ── workspace-scoped API (client "Risk Cloud app" inside 9400848): Agent Studio genies and skills ──
def ws(method, path, body=None):
    tok = dict(l.strip().split('=', 1) for l in open(os.path.join(ROOT, '.env')) if '=' in l)['WORKATO_WS_TOKEN']
    req = urllib.request.Request('https://www.workato.com/api' + path, data=json.dumps(body).encode() if body is not None else None, method=method, headers={'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=90) as r: t = r.read().decode(); return json.loads(t) if t else {}
    except urllib.error.HTTPError as e: return {'error': e.code, 'body': e.read().decode()[:600]}
