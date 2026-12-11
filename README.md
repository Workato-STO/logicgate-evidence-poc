# Risk Cloud Evidence Collection PoC on Workato

A Risk Cloud look-alike application that collects audit evidence from a customer's own systems (Okta, ServiceNow, Salesforce, Jira) through Workato Embedded. It was built for the LogicGate and Workato Evidence Collection proof of concept.

The application has three parts:

- **AI Assistant.** A Workato Agent Studio agent that answers evidence requests in plain language, using MCP tools that run on the customer's stored connections. When no tool can read what the user asks for, Airo (Workato's builder) creates the tool.
- **Evidence collection.** Pre-built recipes for three control tests (deprovisioning and dormant accounts, privileged account MFA, change management authorization), a read-only runtime API, connection health and a scorecard of the 13 expected results.
- **Integration Hub.** Connect a system with the embedded connection widget, choose the data to pull, and schedule it.

## How the agent works

```mermaid
flowchart LR
  U([Risk Cloud user]) -->|chat message| APP[Risk Cloud app<br/>Node server]
  APP -->|POST agent/chat| CHAT[Chat endpoint<br/>API Platform recipe]
  CHAT --> AG[Risk Cloud AI Assistant<br/>Agent Studio agent]
  AG -->|calls| T1[Evidence tools<br/>one skill per record type]
  AG -->|calls| T2[Field tools<br/>metadata only]
  AG -->|calls| C1[Request a new tool]
  AG -->|calls| C2[Schedule evidence pull]
  T1 & T2 -->|read-only GET| CONN[(Customer's stored connections<br/>Okta, ServiceNow, Salesforce, Jira)]
  MCP[Risk Cloud Evidence<br/>MCP server] -.publishes the same tools.-> T1
  EXT([Any MCP client]) -.-> MCP
  APP -->|reads the job of Request a new tool| C1
  APP -->|Airo MCP| AIRO[Airo<br/>builds the skill]
  AIRO -->|package import, bind connection,<br/>attach to MCP server and agent| T1
  APP -->|reads the job of Schedule evidence pull| C2
  APP -->|creates| REC[Scheduled recipe<br/>GET, then CSV to Risk Cloud]
  REC --> CONN
```

The agent never holds a credential. Every tool is a Workato skill recipe with one read-only request on the connection the customer authorized.

### One request, step by step

```mermaid
sequenceDiagram
  actor User
  participant App as Risk Cloud app
  participant Agent as Agent Studio agent
  participant Tools as MCP tools (skills)
  participant Airo
  participant Sys as Customer system

  User->>App: "P1 incidents open more than 7 days, every quarter"
  App->>Agent: message + list of connected systems
  Agent->>Agent: Which tool reads incidents? None.
  Agent->>Tools: Request a new tool (name, path template, parameters)
  Agent-->>App: "I need a tool that reads ServiceNow incidents"
  App->>App: Read the request from the skill's job
  alt Ask before building is on
    App-->>User: Proposal card: Build the tool / Not now
    User->>App: Build the tool
  end
  App->>Airo: Build the skill (read-only GET on the ServiceNow connector)
  Airo-->>App: Skill ready
  App->>App: Import into the customer workspace, bind the stored connection,<br/>add retries, attach to the MCP server and the agent
  App->>Agent: "The tool is ready, complete the request"
  Agent->>Tools: Search ServiceNow incidents (query, limit, fields)
  Tools->>Sys: GET /api/now/table/incident
  Sys-->>Tools: rows
  Agent->>Tools: Schedule evidence pull (path, columns, quarterly)
  App->>App: Create the scheduled recipe, run it once
  App-->>User: Answer, trace of every step, link to the CSV
```

Why the build step runs in the application and not inside the agent: Airo is reached through its MCP endpoint with the partner's (LogicGate's) credentials, and the built skill has to be deployed into the right customer workspace and bound to that customer's connection. The application owns that orchestration. A chat started directly in the Workato Agent Studio console therefore stops after "Request a new tool": nothing is listening for it there.

### Fields and mappings

Three metadata tools let the agent answer questions such as "which fields does the incident object have" and propose field mappings:

| Tool | Request |
|---|---|
| List ServiceNow table fields | `GET /api/now/table/sys_documentation` filtered on the table names |
| Describe Okta schema | `GET /api/v1/meta/schemas/user/default` |
| List Salesforce object fields | SOQL on `FieldDefinition` |

They return field names, labels and types, never records.

## Repository map

| Path | What it is |
|---|---|
| `server.js` | Express server: Workato Embedded API broker, connection widget and embedded Automation Studio links (JWT), Integration Hub, data pulls, sign-in |
| `poc.js` | Evidence PoC: evidence ingestion, control test evaluation, scorecard, runtime API client, the agent loop (`agentRun`), Airo build orchestration |
| `index.html`, `assets/poc-ui.js` | Single-page front end |
| `catalog.js`, `clock.js` | Source catalog, schedules, scheduler trigger schema |
| `connector/` | Mock LogicGate Risk Cloud connector (Workato Connector SDK, Ruby) |
| `wel/` | Business rules of the evidence recipes, in Workato Expression Language |
| `scripts/airo_build.py` | Builds one tool with Airo and deploys it to the customer workspace |
| `scripts/setup-agent.py` | Creates the agent, the MCP server, the control skills and the chat endpoint |
| `scripts/build-evidence.py`, `scripts/build-runtime-api.py` | Build the evidence recipes and the runtime API recipes |
| `scripts/genie-instructions.txt` | The agent's instructions |
| `Dockerfile`, `entrypoint.sh`, `deploy.sh` | Container image and DigitalOcean App Platform deployment |
| `POC_EVIDENCE.md`, `RUN_OF_SHOW.md` | PoC notes and demo script |

## Run it

The server needs a `.env` file (Workato API token of the embedding partner, vendor ID, customer workspace ID, folder and connection IDs, runtime API URL and token) and the JWT key pair for Workato Embedded in `keys/`. Neither is in this repository.

```bash
npm install
```

```bash
node server.js
```

Set `APP_USER` and `APP_PASSWORD` to put the whole application behind a sign-in page (used for the hosted copy).

## Security notes

- Every request to a customer system is a GET made by Workato on the customer's stored connection. The application and the agent never see a credential.
- Credentials are entered in the Workato connection widget, framed inside the application.
- No secret is stored in this repository or in the container image; the hosted copy receives them as encrypted environment variables.
