# Evidence Collection PoC (LogicGate + Workato): run of show

Risk Cloud mock on workspace **9400848**, project "LogicGate <> Workato: Evidence Collection POC" (folder 36471891), using the
Okta and ServiceNow connections already stored there. Start the app with `node server.js` (port 3042) and open it in Chrome.
The landing page is **Control tests**; **PoC scorecard** is the page to keep open during the review.

## The eight scenarios

| # | Scenario | Where to show it | State |
| --- | --- | --- | --- |
| 1 | Connect Okta with an API token | Connections → Okta → Add connection, type "API key" | Connection window verified; needs LogicGate's token to complete |
| 2 | Okta OAuth 2.0 client credentials, read-only scopes, private key JWT | Connections → Okta → Add connection, type "Client credentials" (client ID + private key PEM), then **Use for evidence** | Same: needs LogicGate's service app |
| 3 | Evidence with pre-built Okta capabilities | Control tests → Collect now (recipe EV1) | Verified: 9 users, 7 of 7 expected results |
| 4 | Same evidence with calls defined at runtime | Runtime calls → page size 3 → Run | Verified: 14 calls, 3 pages by cursor, CSV identical to EV1 |
| 5 | Connect flow the Okta admin sees | Connections → Add connection: 5-step guide next to the credential form | Verified (guide is under one page) |
| 6 | ServiceNow changes + approvals, Nov 1–30, 2026 | Control tests → Change management authorization (recipe EV2) | Verified: 5 changes, 6 approvals, PDF hash matches, 6 of 6 |
| 7 | Revoked Okta token / rotated ServiceNow password | After the revoke: Collect now → run fails → control test flagged → Connections shows the cause and Reconnect | Failure path verified with a forced source error; not yet with a real revoked credential |
| 8 | Collect anything: P1 incidents open > 7 days, saved quarterly | Evidence agent → first suggestion | Verified: about 45 s request to evidence, 5 runtime calls, 1 recipe created, 19 rows, 2 tasks per run |

## Agentic layer (added Dec 1): Agent Studio agent, MCP server, tools built by Airo

The landing page is now **AI Assistant**. It talks to a real Agent Studio agent in workspace 9400848, not to a model inside the app.

| Asset (folder "5. MCP tools and agent", 36541182) | ID | Role |
| --- | --- | --- |
| Agent **Risk Cloud AI Assistant** | gin-AcXTwPLN-RwDR3t-CD | Instructions in `scripts/genie-instructions.txt`. Skills: every evidence tool + "Request a new tool" + "Schedule evidence pull". |
| MCP server **Risk Cloud Evidence** | mcps-AcXTwLzw-NkX-CD, https://38821.apim.mcp.workato.com | Publishes the evidence tools to any MCP client (token in `.env`, `MCP_TOKEN`). |
| Evidence tools | "List Okta users", "Search ServiceNow change requests" | One read-only skill per record type, on the stored Okta / ServiceNow connection, with 3 retries. Built by Airo. |
| Control skills | 84149467 Request a new tool, 84149468 Schedule evidence pull | The agent calls them; the app reads the call and does the work. |
| Chat endpoint | 84149469, `POST …/agent/chat` | API trigger → Assign task to genie → answer. |

**The loop to demo (scenario 8):** ask for "ServiceNow P1 incidents open for more than 7 days, every quarter". No tool reads incidents, so the
agent calls *Request a new tool* → the app runs `scripts/airo_build.py` (Airo MCP builds the skill in the parent workspace, package import
into 9400848, bound to the stored ServiceNow connection, attached to the MCP server and the agent, agent restarted) → the agent calls the
new tool → calls *Schedule evidence pull* → the quarterly recipe is created and its first run delivers the CSV. Measured: 70 to 180 s end
to end, of which Airo is 30 to 110 s. A request that an existing tool covers ("List the Okta users that are suspended") answers in about 8 s.

**Agents & MCP** page: the agent, the MCP server with its URL, the tools (with who asked for them) and the agent's activity. Remove an
Airo-built tool there to replay the scenario. Workspace API client "Risk Cloud app" 449499 (token `WORKATO_WS_TOKEN`) is what creates and
restarts the agent. Rebuild everything with `scripts/setup-agent.py --tools`; talk to the agent from a terminal with `scripts/chat.py`.

Limits: Airo only runs in the parent workspace, so each new tool is built there and imported; the agent chose the wrong tool once in four
runs before its instructions and the tool descriptions were tightened (3 clean runs since); a new skill is only visible to the agent after a restart.

## What is in Workato

| Folder | Asset | Purpose |
| --- | --- | --- |
| 1. Evidence collection (36540948) | **EV1 \| Okta user access evidence** 84149276 | Daily. Users in every status (paged), privileged users, their roles and MFA factors, one CSV to Risk Cloud. Rules R1–R11 in `wel/okta_*.wel`. |
| | **EV2 \| ServiceNow change request evidence** 84149277 | Daily. Closed changes of the review period (UTC conversion of US Central), every approval, attachments downloaded and hash-checked. Rules R1–R14 in `wel/sn_*.wel`. |
| 2. Runtime API (36540949) | **RT1** 84149190, **RT2** 84149191 | Read-only API endpoints (`POST …/okta/request`, `…/servicenow/request` with `{path}`): the caller picks the endpoint, Workato adds the stored credential. API collection 1456243, client 1334933. |
| 3. Collect anything (36540950) | one **CA \| …** recipe per saved request | Created by the agent: scheduler → custom action → LogicGate "Collect evidence". |
| 4. On-demand runs (36540951) | short-lived copies | "Collect now" / "Run now": a copy that fires at once, removed after its job. |
| Connector | **LogicGate Risk Cloud** 1379182 (mock, v5) | Actions: Upload evidence file, Attach supporting file (size + SHA-256 check), Collect evidence from an API answer, Report failed evidence collection. |

Build scripts: `scripts/setup-poc.py`, `build-runtime-api.py`, `setup-api.py`, `build-evidence.py`, `release-connector.py`.
Helpers: `scripts/rt.py okta 'users?limit=3'`, `scripts/run-now.py <recipe id>`, `scripts/jobs.py <recipe id>`, `scripts/agent-test.py "<request>"`.

## Findings worth saying out loud

- **Pre-built vs configured.** Authentication, paging headers, retries and the ServiceNow attachment download are pre-built. Okta
  admin roles and MFA factors have no pre-built action: they are read with the connector's custom action (a path, no code).
  ServiceNow custom fields and approvals need no code either.
- **Okta client credentials = private key.** The Okta connection offers "Client credentials" with client ID + private key (PEM).
  The ServiceNow connector offers Username/Password, OAuth 2.0 and Password grant: no client-credentials-only option, so
  "not tied to a named admin" means a dedicated web-service-only integration user there.
- **Deprovisioned users** are hidden by Okta's default list; EV1 asks with `search=status pr`.
- **Tasks per run** (measured = formula): Okta 30 at sandbox size (9 users, 5 privileged), 62 at 1,000 users, 357 at 10,000
  (3 per page of 200 users + 4 per privileged user + 7). ServiceNow 9 (7 + 2 per attached file). Saved request 2.
- **ServiceNow sandbox returns intermittent 500s** (about one call in three on Dec 1). Every source call retries 3 times, 5 s apart.
- **Job reports keep only the last pass of a loop** through the API; the Request log says so. The full pass-by-pass report is in
  Automation Studio.

## Limits

- Review period is fixed in EV2 (Nov 1–30, 2026, America/Chicago), as the PoC asks.
- "Privileged" = listed by Okta's role-assignee endpoint; roles granted only through a group were not present in the sandbox and are untested.
- One ServiceNow call returns up to 1,000 changes; no paging loop on that side yet.
- Risk Cloud itself is mocked: evidence files live in `data/evidence`, control-test logic in `poc.js`.
