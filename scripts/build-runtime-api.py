#!/usr/bin/env python3
"""Runtime API: one read-only request recipe per system, exposed on the API Platform of workspace 9400848.
The caller (LogicGate code or its AI agent) decides endpoint, parameters and paging at runtime; Workato adds the
authentication of the customer's stored connection. GET only, so the caller cannot write to the customer's system.
Usage: ./scripts/build-runtime-api.py"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk, rb
S = wk.load(); P = S['poc']; MU = wk.MU; FOLDER = P['folders']['2. Runtime API (agent-defined calls)']
OK = ['status', 'body', 'next_link', 'rate_limit_limit', 'rate_limit_remaining', 'rate_limit_reset']; ERR = ['status', 'message']
SYSTEMS = [
  dict(key='okta', provider='okta', conn=P['okta'], name='RT1 | Okta runtime request (read-only)', title='Okta', base='/api/v1/', sample='users?limit=200',
       headers=('link', 'x_rate_limit_limit', 'x_rate_limit_remaining', 'x_rate_limit_reset')),
  dict(key='servicenow', provider='service_now', conn=P['servicenow'], name='RT2 | ServiceNow runtime request (read-only)', title='ServiceNow', base='/api/now/', sample='table/incident?sysparm_limit=10',
       headers=('link', 'x_total_count')),
]
ids = P.setdefault('runtime', {})
for s in SYSTEMS:
    t = rb.api_trigger([('path', f"Path relative to {s['base']} including the query string, e.g. {s['sample']}", False), ('requested_by', 'Caller (shown in the job report)', True)],
                       [('ok', 200, OK), ('failed', 502, ERR)], f"LogicGate code or its AI agent asks for any {s['title']} endpoint at runtime")
    R = lambda f: rb.pill('workato_api_platform', t['as'], ['request', f])
    call = rb.custom_get(s['provider'], f"GET {s['title']} endpoint chosen at runtime", R('path'),
                         f"Rule 1: GET only (read-only evidence). Rule 2: Workato signs the call with the customer's stored {s['title']} connection, the caller never sees a credential.", s['headers'])
    H = lambda h: rb.pill(s['provider'], call['as'], ['headers', h])
    vals = {'status': 'ok', 'body': rb.pill(s['provider'], call['as'], ['body']), 'next_link': H('link')}
    if s['key'] == 'okta': vals.update({'rate_limit_limit': H('x_rate_limit_limit'), 'rate_limit_remaining': H('x_rate_limit_remaining'), 'rate_limit_reset': H('x_rate_limit_reset')})
    else: vals.update({'rate_limit_limit': H('x_total_count')})
    ok = rb.api_response(t, 200, vals, 'Rule 3: the raw JSON body goes back with the paging link and rate-limit headers, so the caller drives pagination')
    tr, c = rb.TRY([call, ok], [], 'Call the endpoint', f"Rule 4: any {s['title']} error (401 revoked credential, 403 scope, 429 rate limit) is returned to the caller as 502 with the message")
    c['block'] = [rb.api_response(t, 502, {'status': 'error', 'message': rb.pill('catch', c['as'], ['message'])}, 'Tell the caller what the system answered')]
    t['block'] = [tr]
    cfg = [rb.app('workato_api_platform'), rb.app(s['provider'], s['conn'])]
    ids[s['key']] = rb.upsert(s['name'], f"Read-only runtime request to the customer's {s['title']}: the caller chooses the endpoint, Workato handles authentication. Used by LogicGate code and by the Risk Cloud AI agent.", rb.finish(t), cfg, FOLDER)
wk.save(S)
