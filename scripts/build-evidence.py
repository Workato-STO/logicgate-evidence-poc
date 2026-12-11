#!/usr/bin/env python3
"""Evidence collection recipes of the PoC in workspace 9400848, folder "1. Evidence collection". One recipe per flow, business
rules in WEL (wel/*.wel, rules numbered in the code comments), source calls on the customer's stored connection:
  EV1 | Okta user access evidence            → deprovisioning & dormant accounts, privileged account MFA
  EV2 | ServiceNow change request evidence   → change management authorization
Usage: ./scripts/build-evidence.py [okta|servicenow]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import wk, rb
from wel_lib import wel_step, field
from rb import W, pill, dp
S = wk.load(); P = S['poc']; FOLDER = P['folders']['1. Evidence collection']
LG = S['connector']['name']; LG_CONN = S['connection']['id']
WEL = lambda n: open(os.path.join(wk.ROOT, 'wel', n)).read()
ONLY = sys.argv[1] if len(sys.argv) > 1 else None
ids = P.setdefault('evidence', {})
def guard(call, control, source, what):
    """Source call with automatic retry (3 times, 5 s apart: rate limits and transient 5xx). If it still fails, Risk Cloud is told and the job stops in error."""
    tr, c = rb.TRY([call], [], None, f"{source} still refuses after 3 retries (revoked credential, missing scope, outage): flag the control test in Risk Cloud and fail the job", retries=3, interval=5)
    c['block'] = [rb.step(LG, 'report_collection_failure', {"control_test": control, "source": source, "error_message": f"{what}: " + pill('catch', c['as'], ['message'])}, 'Risk Cloud shows "evidence not collected" with the reason and asks the customer to reconnect'),
                  rb.stop(f"{source} evidence collection failed: " + pill('catch', c['as'], ['message']), 'Fail the job so the error is visible in the job report')]
    return tr
def config(provider, conn): return [rb.app('clock'), rb.app(provider, conn), rb.app(LG, LG_CONN), rb.app('workato_expression_language'), rb.app('workato_variable')]

# ═════════════════════════ EV1 | Okta user access evidence ═════════════════════════
if ONLY in (None, 'okta'):
    CT = 'Deprovisioning & dormant accounts, Privileged account MFA'; FIRST = 'users?search=status%20pr&limit=200'
    t = rb.clock({"time_unit": "hours", "trigger_every": "24"}, 'Daily collection for the continuous control tests (the first run starts when the recipe is started)')
    pages = rb.declare_list('user_pages', ['users_json'], 'Users read so far, one item per page')
    wp = wel_step('Read one page of users', WEL('okta_page.wel'), [field('body'), field('link')], {}, [field('users_json'), field('next_path'), field('users_on_page', 'integer')],
                  'WEL: R1 all statuses incl. DEPROVISIONED | R2 evidence fields only | R3 next page from the Link header')
    get = rb.custom_get('okta', 'List users (one page)', "=" + dp('workato_expression_language', wp['as'], ['output', 'next_path']) + f".presence || '{FIRST}'",
                        'Okta Users API through the stored connection, 200 users per page. First pass: all users in every status; next passes: the cursor Okta returned.',
                        ('link', 'x_rate_limit_limit', 'x_rate_limit_remaining', 'x_rate_limit_reset'))
    wp['input']['code_input']['data'] = {"body": pill('okta', get['as'], ['body']), "link": pill('okta', get['as'], ['headers', 'link'])}
    wp['visible_config_fields'] += ['code_input.data.body', 'code_input.data.link']
    loop = rb.repeat([guard(get, CT, 'Okta', 'List users'), wp, rb.insert(pages, {"users_json": W(wp, 'users_json')}, 'Keep the page')],
                     [rb.cond(W(wp, 'next_path'), 'present')], 'Pagination: repeat while Okta returns a next page')
    asg = rb.custom_get('okta', 'List users with an admin role', 'iam/assignees/users?limit=200', 'Okta Role Assignment API: every user that holds an administrator role, in one call')
    wv = wel_step('Find the privileged users', WEL('okta_privileged.wel'), [field('pages', 'array', ['users_json']), field('assignees_body')],
                  {"pages": rb.list_value(pages, ['users_json']), "assignees_body": pill('okta', asg['as'], ['body'])},
                  [field('admins', 'array', ['user_id', 'login']), field('admins_with_factors', 'array', ['user_id', 'login']), field('users_total', 'integer'), field('privileged_total', 'integer')],
                  'WEL: R4 privileged = holds any admin role | R5 factors only for privileged users that are not deprovisioned')
    roles = rb.declare_list('role_rows', ['user_id', 'body'], 'Admin role assignments per privileged user')
    f1 = rb.foreach(W(wv, 'admins'), ['user_id', 'login'], [], 'Each privileged user: admin roles')
    gr = rb.custom_get('okta', 'List admin roles of the user', 'users/' + rb.item(f1, 'user_id') + '/roles', 'Okta: roles assigned to this user')
    f1['block'] = [guard(gr, CT, 'Okta', 'List admin roles'), rb.insert(roles, {"user_id": rb.item(f1, 'user_id'), "body": pill('okta', gr['as'], ['body'])}, 'Keep the roles')]
    factors = rb.declare_list('factor_rows', ['user_id', 'body'], 'MFA factors per privileged user')
    f2 = rb.foreach(W(wv, 'admins_with_factors'), ['user_id', 'login'], [], 'Each privileged user: enrolled MFA factors')
    gf = rb.custom_get('okta', 'List MFA factors of the user', 'users/' + rb.item(f2, 'user_id') + '/factors', 'Okta: factors enrolled by this user')
    f2['block'] = [guard(gf, CT, 'Okta', 'List MFA factors'), rb.insert(factors, {"user_id": rb.item(f2, 'user_id'), "body": pill('okta', gf['as'], ['body'])}, 'Keep the factors')]
    we = wel_step('Build the user access evidence file', WEL('okta_evidence.wel'),
                  [field('pages', 'array', ['users_json']), field('roles', 'array', ['user_id', 'body']), field('factors', 'array', ['user_id', 'body'])],
                  {"pages": rb.list_value(pages, ['users_json']), "roles": rb.list_value(roles, ['user_id', 'body']), "factors": rb.list_value(factors, ['user_id', 'body'])},
                  [field('file_name'), field('csv'), field('users_total', 'integer'), field('privileged_total', 'integer'), field('privileged_without_mfa', 'integer'),
                   field('deprovisioned_total', 'integer'), field('suspended_total', 'integer'), field('notes')],
                  'WEL: R6 every user, any status | R7 nine columns | R8 dates as Okta returns them | R9 admin roles | R10 active MFA factors for privileged users | R11 no pass/fail here')
    up = rb.step(LG, 'upload_evidence', {"control_test": CT, "source": "Okta", "file_name": W(we, 'file_name'), "csv": W(we, 'csv'), "notes": W(we, 'notes')},
                 'Deliver the CSV to the two control tests in Risk Cloud, which run the pass / fail logic')
    t['block'] = [pages, loop, guard(asg, CT, 'Okta', 'List admin role assignees'), wv, roles, f1, factors, f2, we, up]
    ids['okta'] = rb.upsert('EV1 | Okta user access evidence', 'Daily: every Okta user (any status) with admin roles and, for privileged users, active MFA factors, as one CSV for the control tests "Deprovisioning & dormant accounts" and "Privileged account MFA". Read-only calls on the customer\'s stored Okta connection.',
                            rb.renumber(t), config('okta', P['okta']), FOLDER)

# ═════════════════════════ EV2 | ServiceNow change request evidence ═════════════════════════
if ONLY in (None, 'servicenow'):
    CT = 'Change management authorization'
    t = rb.clock({"time_unit": "hours", "trigger_every": "24"}, 'Daily collection for the continuous control test (the first run starts when the recipe is started)')
    PERIOD = {"period_start": "2026-11-01", "period_end": "2026-11-30", "timezone": "America/Chicago"}
    w1 = wel_step('Review period', WEL('sn_period.wel'), [field('period_start'), field('period_end'), field('timezone')], dict(PERIOD),
                  [field('from_utc'), field('to_utc'), field('changes_path')], 'WEL: R1 period in US Central | R2 converted to UTC | R3 state Closed, every type | R4 display and stored values')
    gc = rb.custom_get('service_now', 'Search closed change requests', W(w1, 'changes_path'), 'ServiceNow Table API through the stored connection: closed changes of the period, with the custom field u_peer_reviewed_custom')
    w2 = wel_step('Changes in the review period', WEL('sn_changes.wel'), [field('body'), field('from_utc'), field('to_utc')],
                  {"body": pill('service_now', gc['as'], ['body']), "from_utc": W(w1, 'from_utc'), "to_utc": W(w1, 'to_utc')},
                  [field('changes_json'), field('change_count', 'integer'), field('approvals_path'), field('attachments_path')],
                  'WEL: R5 period re-checked on the stored UTC date | R6 approvals in any state | R7 attachments of the changes in scope')
    ga = rb.custom_get('service_now', 'Search approval records', W(w2, 'approvals_path'), 'Related records: every approval of the changes in scope (sysapproval_approver)')
    gt = rb.custom_get('service_now', 'Search attachments', W(w2, 'attachments_path'), 'Related records: files attached to the changes in scope (sys_attachment)')
    ATT = ['sys_id', 'file_name', 'content_type', 'size_bytes', 'sha256', 'change_number']
    w3 = wel_step('Build the change request evidence file', WEL('sn_evidence.wel'), [field('changes_json'), field('approvals_body'), field('attachments_body'), field('period_start'), field('period_end'), field('timezone')],
                  dict(PERIOD, changes_json=W(w2, 'changes_json'), approvals_body=pill('service_now', ga['as'], ['body']), attachments_body=pill('service_now', gt['as'], ['body'])),
                  [field('file_name'), field('csv'), field('period'), field('change_count', 'integer'), field('approval_count', 'integer'), field('attachment_count', 'integer'), field('attachments', 'array', ATT), field('notes')],
                  'WEL: R8 thirteen columns | R9 dates in US Central | R10 every approval, in order | R11 decision date | R12 test plan and custom field | R13 attachment names | R14 no pass/fail here')
    up = rb.step(LG, 'upload_evidence', {"control_test": CT, "source": "ServiceNow", "file_name": W(w3, 'file_name'), "csv": W(w3, 'csv'), "period": W(w3, 'period'), "notes": W(w3, 'notes')},
                 'Deliver the CSV to the control test in Risk Cloud, which runs the pass / fail logic')
    fe = rb.foreach(W(w3, 'attachments'), ATT, [], 'Each attached file of the changes in scope')
    dl = rb.step('service_now', 'download_attachment', {"sys_id": rb.item(fe, 'sys_id')}, 'Pre-built ServiceNow action: download the file content',
                 extended_output_schema=[{"control_type": "text", "label": "File contents", "type": "string", "name": "file_contents", "optional": True}])
    at = rb.step(LG, 'attach_evidence_file', {"control_test": CT, "source": "ServiceNow", "record_ref": rb.item(fe, 'change_number'), "file_name": rb.item(fe, 'file_name'), "content_type": rb.item(fe, 'content_type'),
                 "content": pill('service_now', dl['as'], ['file_contents']), "expected_sha256": rb.item(fe, 'sha256'), "expected_size": rb.item(fe, 'size_bytes')},
                 'Attach the file to the evidence; Risk Cloud checks size and SHA-256 against the values ServiceNow reported')
    fe['block'] = [guard(dl, CT, 'ServiceNow', 'Download attachment'), at]
    t['block'] = [w1, guard(gc, CT, 'ServiceNow', 'Search change requests'), w2, guard(ga, CT, 'ServiceNow', 'Search approvals'), guard(gt, CT, 'ServiceNow', 'Search attachments'), w3, up, fe]
    ids['servicenow'] = rb.upsert('EV2 | ServiceNow change request evidence', 'Daily: change requests closed in the review period (Nov 1 to Nov 30, 2026, US Central) with every approval record and the attached files, as one CSV plus the files for the control test "Change management authorization". Read-only calls on the customer\'s stored ServiceNow connection.',
                                  rb.renumber(t), config('service_now', P['servicenow']), FOLDER)
wk.save(S)
