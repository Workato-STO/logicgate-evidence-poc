"""WEL (Workato Expression Language) step builder: workato_expression_language.eval with a declared input schema
(code_input.schema + code_input.data, exactly as the recipe builder saves it) and output schema."""
import json, uuid
def _f(name, typ='string', props=None):
    if typ == 'array':
        return {"name": name, "label": name, "type": "array", "of": "object", "optional": True, "properties": [_f(*p) if isinstance(p, tuple) else _f(p) for p in props or []]}
    ct = {'string': 'text', 'integer': 'integer', 'number': 'number', 'boolean': 'checkbox'}[typ]
    return {"name": name, "label": name, "type": typ, "optional": True, "control_type": ct}
def _eis(f):
    y = {"label": f['label'], "type": f['type'], "name": f['name'], "optional": True, "extends_schema": False}
    if f['type'] == 'array': y.update({"of": "object", "properties": [_eis(p) for p in f['properties']]})
    else: y['control_type'] = f['control_type']
    return y
def field(name, typ='string', props=None): return _f(name, typ, props)
def wel_step(name, code, inputs, values, outputs, comment):
    """inputs/outputs: lists of field(...); values: {input name: value or list mapping}"""
    schema = json.dumps(inputs)
    eis = [{"label": "Input fields", "type": "object", "name": "code_input", "optional": True, "sticky": True, "extends_schema": False, "override": True, "initially_expanded": True,
            "properties": [{"control_type": "schema-designer", "label": "Schema", "type": "string", "name": "schema", "optional": True, "sticky": True, "extends_schema": True,
                            "sample_data_type": "json_input", "schema_neutral": True, "change_on_blur": True},
                           {"label": "Data", "type": "object", "name": "data", "extends_schema": False, "properties": [_eis(f) for f in inputs]}]}]
    def out_eis(f):
        y = {"name": f['name'], "label": f['label'], "type": f['type'], "optional": True, "extends_schema": False}
        if f['type'] == 'array': y.update({"of": "object", "properties": [out_eis(p) for p in f['properties']]})
        else: y['control_type'] = f['control_type']
        if f['type'] == 'integer': y['parse_output'] = 'integer_conversion'
        return y
    return {"number": 0, "provider": "workato_expression_language", "name": "eval", "as": f"eval_{uuid.uuid4().hex[:4]}", "keyword": "action",
            "uuid": str(uuid.uuid4()), "skip": False, "comment": comment,
            "input": {"name": name, "payload_asset_type": "inline", "code": code, "code_input": {"schema": schema, "data": values}, "code_output_schema_json": json.dumps(outputs)},
            "visible_config_fields": ["name", "payload_asset_type", "code_input", "code_input.schema", "code_input.data"] + [f"code_input.data.{k}" for k in values] + ["code", "code_output_schema_json"],
            "extended_input_schema": eis,
            "extended_output_schema": [{"name": "version", "type": "string", "label": "Version", "optional": True, "control_type": "text"},
                                       {"name": "output", "type": "object", "label": "Output", "properties": [out_eis(f) for f in outputs]}]}
