"""Recipe-JSON helpers shared by the build scripts (steps, blocks, pills, API trigger, upsert into workspace 9400848)."""
import json, os, uuid, copy, time
import wk
HERE = os.path.dirname(os.path.abspath(__file__))
sfx = lambda: uuid.uuid4().hex[:4]
def dp(provider, line, path): return "_dp('" + json.dumps({"pill_type": "output", "provider": provider, "line": line, "path": path}, separators=(',', ':')) + "')"
def pill(provider, line, path): return "#{" + dp(provider, line, path) + "}"
def txt(*names): return [{"control_type": "text", "label": n.replace('_', ' ').capitalize(), "type": "string", "name": n, "optional": True} for n in names]
def step(provider, name, inp, comment=None, keyword='action', **extra):
    s = {"number": 0, "provider": provider, "name": name, "as": f"{name.strip('_')[:20]}_{sfx()}", "keyword": keyword, "input": inp, "uuid": str(uuid.uuid4()), "skip": False}
    if comment: s["comment"] = comment
    s.update(extra); return s
def block(keyword, inp=None, steps=None, comment=None, **extra):
    s = {"number": 0, "keyword": keyword, "as": f"{keyword}_{sfx()}", "input": inp or {}, "uuid": str(uuid.uuid4()), "skip": False, "block": steps or []}
    if comment: s["comment"] = comment
    s.update(extra); return s
def cond(lhs, op, rhs=None):
    c = {"operand": op, "lhs": lhs, "uuid": str(uuid.uuid4())}
    if rhs is not None: c["rhs"] = rhs
    return c
def IF(conditions, steps, comment=None, operand='and'): return block('if', {"type": "compound", "operand": operand, "conditions": conditions}, steps, comment)
def ELSE(steps, comment=None): return block('else', {}, steps, comment)
def TRY(steps, catch_steps, comment=None, catch_comment=None, retries=0, interval=2):
    c = block('catch', {"retry_interval": interval, "max_retry_count": retries}, catch_steps, catch_comment)
    return block('try', {}, steps + [c], comment), c
def renumber(code):
    n = [0]
    def walk(s):
        s["number"] = n[0]; n[0] += 1
        for c in s.get("block", []): walk(c)
    walk(code); return code
# ── native connector custom action (GET, raw JSON body + selected response headers) ──
ADHOC_EIS = [{"control_type": "text", "label": "Path", "name": "path", "optional": False, "type": "string"},
             {"control_type": "select", "default": "json", "extends_schema": True, "label": "Response type", "name": "response_type", "optional": True, "pick_list": [["JSON response", "json"], ["Raw JSON Response", "raw"], ["XML Response", "xml2"], ["Raw response", "text"]], "sticky": False, "type": "string"},
             {"control_type": "schema-designer", "extends_schema": True, "label": "Response headers", "name": "response_headers", "optional": True, "type": "string"}]
def custom_get(provider, title, path, comment, headers=()):
    hs = [{"control_type": "text", "label": h.replace('_', ' ').capitalize(), "type": "string", "name": h} for h in headers]
    eos = [{"label": "Body", "name": "body", "optional": True, "type": "string", "control_type": "text"}]
    inp = {"mnemonic": title[:60], "verb": "get", "response_type": "raw", "path": path, "output": "[]"}
    if hs: inp["response_headers"] = json.dumps(hs); eos.append({"label": "Headers", "name": "headers", "optional": True, "type": "object", "properties": [dict(h, optional=True) for h in hs]})
    return step(provider, '__adhoc_http_action', inp, comment, extended_input_schema=ADHOC_EIS, extended_output_schema=eos)
# ── API Platform trigger / response ──
_TPL = json.load(open(os.path.join(HERE, 'tpl_api_recipe.json')))
def _find(s, name):
    if s.get('name') == name: return s
    for c in s.get('block') or []:
        f = _find(c, name)
        if f: return f
def api_trigger(request_fields, responses, comment):
    """request_fields: [(name, label, optional)], responses: [(name, code, [field names])]"""
    t = {k: copy.deepcopy(v) for k, v in _TPL.items() if k != 'block'}
    t['as'] = f"receive_request_{sfx()}"; t['uuid'] = str(uuid.uuid4()); t['comment'] = comment
    req = [{"name": n, "type": "string", "optional": o, "control_type": "text", "label": l} for n, l, o in request_fields]
    t['input'] = {"request": {"content_type": "json", "schema": json.dumps(req)}, "response": {"content_type": "json", "responses": [{"name": n, "http_status_code": str(c), "body_schema": json.dumps(txt(*f))} for n, c, f in responses]}}
    t['toggleCfg'] = {f"response.responses.{i}.http_status_code": True for i in range(len(responses))}
    t['dynamicPickListSelection'] = {"request.content_type": "JSON", "response.content_type": "JSON"}
    eos = [e for e in t.get('extended_output_schema', []) if e['name'] != 'request']
    eos.append({"label": "Request", "type": "object", "name": "request", "extends_schema": False, "properties": [dict(f, extends_schema=False) for f in req]})
    t['extended_output_schema'] = eos; t['block'] = []; t['_responses'] = responses
    return t
def api_response(trigger, code, values, comment=None):
    responses = trigger['_responses']; fields = next(f for n, c, f in responses if str(c) == str(code))
    eis = [{"control_type": "select", "label": "Response", "type": "string", "name": "http_status_code", "pick_list": [[n, str(c)] for n, c, f in responses], "extends_schema": True, "change_on_blur": True},
           {"label": "Response body", "type": "object", "name": "response", "extends_schema": False, "properties": [dict(p, extends_schema=False) for p in txt(*fields)]}]
    return step('workato_api_platform', 'return_response', {"http_status_code": str(code), "response": values}, comment, extended_input_schema=eis,
                visible_config_fields=["http_status_code", "response"] + [f"response.{k}" for k in values])
def finish(trigger):
    trigger.pop('_responses', None); return renumber(trigger)
def app(provider, account_id=None): return {"keyword": "application", "name": provider, "provider": provider, "account_id": account_id}
# ── upsert ──
def recipes_in(folder):
    out = []
    for page in range(1, 6):
        r = wk.call('GET', f"{wk.MU}/recipes?per_page=100&page={page}&folder_id={folder}"); items = r.get('items') or r.get('result') or []; out += items
        if len(items) < 100: break
    return [x for x in out if str(x.get('folder_id')) == str(folder)]
def upsert(name, description, code, config, folder, start=True):
    cur = next((x for x in recipes_in(folder) if x['name'] == name), None)
    body = {'recipe': {'name': name, 'description': description, 'code': json.dumps(code), 'config': json.dumps(config), 'folder_id': str(folder)}}
    if cur:
        rid = cur['id']; wk.call('PUT', f"{wk.MU}/recipes/{rid}/stop"); r = wk.call('PUT', f"{wk.MU}/recipes/{rid}", body)
    else:
        r = wk.call('POST', f"{wk.MU}/recipes", body); rid = (r.get('result') or r).get('id')
    if not rid or r.get('success') is False: raise SystemExit(f"{name}: {json.dumps(r)[:800]}")
    st = wk.call('PUT', f"{wk.MU}/recipes/{rid}/start") if start else {'success': 'not started'}
    print(f"{'updated' if cur else 'created'} {rid} {name} → start {json.dumps(st)[:600]}")
    return rid
# ── evidence-flow helpers ──
CUR = {"path_element_type": "current_item"}
def W(w, *path): return pill('workato_expression_language', w['as'], ['output', *path])
def declare_list(name, cols, comment):
    props = [{"control_type": "text", "label": c, "type": "string", "name": c, "optional": True, "extends_schema": False} for c in cols]
    return step('workato_variable', 'declare_list', {"name": name, "list_item_schema_json": json.dumps([{"control_type": "text", "name": c, "label": c, "optional": True, "type": "string"} for c in cols])}, comment,
                visible_config_fields=["name", "list_item_schema_json"],
                extended_input_schema=[{"label": "Items", "type": "array", "name": "list_items", "optional": True, "extends_schema": False, "properties": props, "of": "object"}],
                extended_output_schema=[{"label": name, "type": "array", "name": "list_items", "optional": False, "extends_schema": False, "properties": props, "of": "object"}])
def list_pill(lst, col=None): return pill('workato_variable', lst['as'], ['list_items'] + ([CUR, col] if col else []))
def list_value(lst, cols): return dict([("____source", list_pill(lst))] + [(c, list_pill(lst, c)) for c in cols])
def insert(lst, item, comment):
    props = [{"control_type": "text", "label": c, "type": "string", "name": c, "optional": True, "extends_schema": False} for c in item]
    return step('workato_variable', 'insert_to_list', {"location": "end", "name": f"{lst['uuid']}:{lst['as']}", "list_item": item}, comment,
                dynamicPickListSelection={"name": lst['input']['name']}, visible_config_fields=["location", "name", "list_item"] + [f"list_item.{c}" for c in item],
                extended_input_schema=[{"label": "List item", "type": "object", "name": "list_item", "optional": False, "extends_schema": False, "properties": props}], extended_output_schema=[])
def foreach(source, cols, steps, comment):
    return block('foreach', {"source": source}, steps, comment, source=source, repeat_mode="simple", extended_input_schema=[],
                 extended_output_schema=[{"control_type": "text", "label": c, "type": "string", "name": c, "extends_schema": False} for c in cols])
def item(fe, col): return pill('foreach', fe['as'], [col])
def repeat(steps, conditions, comment):
    w = block('while_condition', {"operand": "and", "type": "compound", "conditions": conditions}); w.pop('block'); w.update(extended_input_schema=[], extended_output_schema=[])
    return block('repeat', {}, steps + [w], comment, extended_input_schema=[], extended_output_schema=[])
def stop(reason, comment): 
    s = block('stop', {"stop_reason": reason, "stop_with_error": "true"}, None, comment, visible_config_fields=["stop_reason", "stop_with_error"], extended_input_schema=[], extended_output_schema=[]); s.pop('block'); return s
def clock_schema(unit):
    return [{"control_type": "integer", "default": "5", "enforce_template_mode": True, "extends_schema": True, "hint": "Define repeating schedule. Enter whole numbers only.", "label": "Trigger every", "name": "trigger_every", "optional": False, "suffix": {"text": unit}, "type": "string"},
            {"control_type": "select", "extends_schema": False, "label": "Timezone", "name": "timezone", "optional": True, "pick_list": "timezone_id_global_pick_list", "pick_list_connection_less": True, "type": "string"},
            {"control_type": "date_time", "enforce_template_mode": True, "extends_schema": True, "label": "Start after", "name": "start_after", "optional": True, "parse_output": "date_time_conversion", "since_field": True, "type": "date_time", "ignore_timezone": True, "render_input": "date_time_conversion"}]
def clock(inp, comment, months=False):
    # Without this schema Workato drops trigger_every when the recipe is saved and the trigger falls back to every 5 minutes.
    eis = json.load(open(os.path.join(HERE, 'clock_months_schema.json'))) if months else clock_schema(inp['time_unit'])
    extra = {"dynamicPickListSelection": {"time_unit": "Months", "days_of_month": [{"label": inp['days_of_month'], "value": inp['days_of_month']}]}} if months else {}
    t = step('clock', 'scheduled_event', inp, comment, keyword='trigger', extended_input_schema=eis, extended_output_schema=[], visible_config_fields=list(inp.keys()), **extra); t['block'] = []; return t
