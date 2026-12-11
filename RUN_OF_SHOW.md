# Risk Cloud Integration Hub: run of show

LogicGate Risk Cloud look-alike on Workato Embedded. Managed workspace **9400848 "Logicgate"** (parent 2232127).
Start: launch entry `logicgate-integration-hub` (port 3042), or `node server.js`. Open http://localhost:3042 in Chrome
(embedded Workato frames need third-party cookies; the Claude browser pane shows them blank).

> The Evidence Collection PoC (Okta + ServiceNow evidence, runtime calls, evidence agent) is described in `POC_EVIDENCE.md`.

## What LogicGate asked for, and where it is shown

| Ask | Where |
| --- | --- |
| 1. End users enter credentials to third-party systems | Integration Hub > Connect on any tile. The Workato connection widget opens inside Risk Cloud; credentials never touch the app. |
| 2. Users select the data (endpoints) to pull | Step 2 of the same dialog: tick one or more endpoints, fill their parameters, or add "Another endpoint" by path. Step 3 maps each to a Risk Cloud workflow and a schedule. |
| 3. Generic connector with any credential type | The "Custom API" tile (and every amber "HTTP connector" tile: Tenable, CrowdStrike, SentinelOne, Entra ID, KnowBe4, NVD, EPSS). Runs on Workato's universal HTTP connector: None, Basic, Digest, header / API key, query params, OAuth 2.0 auth code and client credentials, Azure OAuth, AWS keys and IAM role, NTLM, custom. |
| 4. Prompt an AI to create a data pull | Home prompt box or AI Assistant. "Pull tickets from this Jira board down once per day for me" returns a plan card; Connect, then Create. |

## Storyline (about 8 minutes)

1. **Home.** One EPSS pull already runs daily; KPIs and recent runs are live from Workato.
2. **Integration Hub.** Blue "Native connector" tiles vs amber "HTTP connector" tiles. Open **Jira > Connect**: the credential window (API token or OAuth). Sign in with a real Jira site, pick "Issues of a project or board", enter the project key, map to Issues & Findings, daily. The first run starts at once; Data pulls shows it and Records fills.
3. **Custom API.** "+ Connect an API", name it (e.g. Archer), show the authentication list in the widget. For a live result without credentials use the **NIST NVD** tile (already connected, auth None): "+ Data pull" > CVEs by keyword > `openssl`.
4. **Data pulls.** Toggle on/off, Run now (about 6 s), open one: endpoint, runs, imported records, "Open in Automation Studio".
5. **AI Assistant.** The Jira sentence, then "Also pull EPSS exploit scores every hour" (creates and runs in front of the audience), then "Bring findings from our Archer instance into the risk register every day" (falls back to the universal connector).
6. **Automation Studio.** The same pulls as recipes in the customer's workspace, for LogicGate's own builders.

## Workato assets (workspace 9400848)

- Project folder 36329202 "Risk Cloud Integration Hub": 1. Connections 36329203, 2. Data pulls 36329204, 3. On-demand runs 36329451.
- Custom connector **LogicGate Risk Cloud 1379182** (`logic_gate_risk_cloud_connector_9400848_1794861899`, mock, source in `connector/`,
  `scripts/release-connector.py`), connection 22512338 "Risk Cloud (demo tenant)". Action `import_records` takes the raw JSON of any
  endpoint, finds the rows and returns one Risk Cloud record per row.
- HTTP connections: 22512367 "FIRST EPSS (HTTP)", 22512554 "NIST NVD (HTTP)" (auth None).
- Each data pull = one recipe: Scheduler trigger > source call (connector custom action for native apps, HTTP "Send request" for the
  universal connector) > LogicGate "Import records". Built by `buildRecipe()` in `server.js`.

## Good to know

- Verified with real credentials: Jira, ServiceNow, Salesforce and Confluence endpoint paths (tested read-only on parent-workspace
  connections), and the whole HTTP path (EPSS, NVD) inside 9400848. Okta, GitHub, Zendesk, PagerDuty, BambooHR and the vendor presets
  (Tenable, CrowdStrike, SentinelOne, Entra ID, KnowBe4) use the documented API paths but have not been run against a live account.
- Each run reads one page (10 to 100 rows). No pagination or incremental cursor yet.
- Risk Cloud itself is mocked: records live in `scenarios.json`, read from the Workato job output.
- "Run now" creates a short-lived copy of the recipe in "3. On-demand runs" and deletes it after the job, because the Workato
  scheduler does not fire on restart.
- Schedules are interval based (15 min, 1 h, 24 h, 168 h) so the first run happens at creation. The scheduler trigger must carry its input schema (`clock.js`): without it Workato drops the interval and the recipe runs every 5 minutes (this happened to the six pulls created on Nov 16 until Dec 1).
- The assistant uses the Anthropic API key in `.env` (copied from the Kahuna hub); without it a keyword matcher answers.
- Reset the demo: delete pulls in the app, or empty `pulls`, `runs`, `records` in `scenarios.json` and delete the recipes in folder 2.
