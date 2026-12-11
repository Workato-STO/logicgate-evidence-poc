'use strict';
/**
 * Source catalog of the Risk Cloud Integration Hub.
 *
 *   kind 'native'  → a Workato connector exists. Credentials go through its connection widget and every endpoint is a
 *                    custom action of that connector (path relative to the connector's base URI, shown in `base`).
 *   kind 'generic' → no native connector. The source runs on Workato's universal HTTP connector (provider `rest`), whose
 *                    connection accepts any credential type; endpoints are full URLs.
 *
 * Endpoint fields: path|url (with {param} placeholders, {limit} is always available), records_path (dotted path of the
 * list in the answer, '' when the answer is the list), key/title/status (dotted paths inside a row), dest (suggested
 * Risk Cloud application / workflow).
 */
const D = {
  issues: ['IT Risk Management', 'Issues & Findings'], risks: ['IT Risk Management', 'Risk Register'], assets: ['IT Risk Management', 'Asset Inventory'],
  vendors: ['Third-Party Risk Management', 'Vendor Inventory'], evidence: ['Controls Compliance', 'Control Evidence'], access: ['Controls Compliance', 'User Access Reviews'],
  incidents: ['Incident Management', 'Security Incidents'], vulns: ['Vulnerability Management', 'Vulnerability Findings'],
};
const AUTH_TYPES = ['None', 'Basic', 'Digest', 'Header auth (API key / bearer token)', 'Query params', 'OAuth 2.0 authorization code', 'OAuth 2.0 client credentials', 'AWS access key', 'AWS IAM role', 'Azure OAuth 2.0', 'On-prem NTLM', 'Custom'];

const CATALOG = [
  // ── Native connectors ──────────────────────────────────────────────────────
  { id: 'jira', kind: 'native', provider: 'jira', name: 'Jira', vendor: 'Atlassian', category: 'Ticketing & ITSM', featured: true, base: '/rest/api/2/', verified: true,
    tagline: 'Pull issues, projects and users from Jira Software and Jira Service Management into Risk Cloud workflows.',
    endpoints: [
      { id: 'issues', name: 'Issues of a project or board', description: 'Tickets of one Jira project (the project behind a board), newest first.', path: 'search/jql?jql=project%3D{project}+ORDER+BY+updated+DESC&maxResults={limit}&fields=summary,status,priority,assignee,issuetype,created,updated,labels',
        params: [{ name: 'project', label: 'Project key', required: true, hint: 'Key of the project or board, e.g. SEC' }], records_path: 'issues', key: 'key', title: 'fields.summary', status: 'fields.status.name', dest: D.issues },
      { id: 'issues_jql', name: 'Issues matching a JQL filter', description: 'Any saved filter or JQL query.', path: 'search/jql?jql={jql}&maxResults={limit}&fields=summary,status,priority,assignee,issuetype,created,updated,labels',
        params: [{ name: 'jql', label: 'JQL', required: true, default: 'created >= -30d ORDER BY created DESC', hint: 'e.g. labels = security AND status != Done' }], records_path: 'issues', key: 'key', title: 'fields.summary', status: 'fields.status.name', dest: D.issues },
      { id: 'projects', name: 'Projects', description: 'All projects visible to the connected account.', path: 'project/search?maxResults={limit}', records_path: 'values', key: 'key', title: 'name', status: 'projectTypeKey', dest: D.assets },
      { id: 'users', name: 'Users', description: 'Atlassian accounts with access to the site, for access reviews.', path: 'users/search?maxResults={limit}', records_path: '', key: 'accountId', title: 'displayName', status: 'accountType', dest: D.access },
    ] },
  { id: 'servicenow', kind: 'native', provider: 'service_now', name: 'ServiceNow', vendor: 'ServiceNow, Inc.', category: 'Ticketing & ITSM', featured: true, base: '/api/now/', verified: true,
    tagline: 'Incidents, changes, CMDB assets and vulnerable items from any ServiceNow table.',
    endpoints: [
      { id: 'incidents', name: 'Incidents', description: 'Incident table, most recently updated first.', path: 'table/incident?sysparm_limit={limit}&sysparm_display_value=true&sysparm_query=ORDERBYDESCsys_updated_on&sysparm_fields=number,short_description,state,priority,category,assigned_to,opened_at,sys_updated_on', records_path: 'result', key: 'number', title: 'short_description', status: 'state', dest: D.incidents },
      { id: 'changes', name: 'Change requests', description: 'Change requests for change-management controls.', path: 'table/change_request?sysparm_limit={limit}&sysparm_display_value=true&sysparm_query=ORDERBYDESCsys_updated_on&sysparm_fields=number,short_description,state,risk,type,assigned_to,start_date,end_date', records_path: 'result', key: 'number', title: 'short_description', status: 'state', dest: D.evidence },
      { id: 'cmdb', name: 'CMDB servers', description: 'Server configuration items from the CMDB.', path: 'table/cmdb_ci_server?sysparm_limit={limit}&sysparm_display_value=true&sysparm_fields=name,sys_id,os,operational_status,ip_address,environment,sys_updated_on', records_path: 'result', key: 'sys_id', title: 'name', status: 'operational_status', dest: D.assets },
      { id: 'vulns', name: 'Vulnerable items', description: 'Vulnerability Response vulnerable items.', path: 'table/sn_vul_vulnerable_item?sysparm_limit={limit}&sysparm_display_value=true', records_path: 'result', key: 'number', title: 'short_description', status: 'state', dest: D.vulns },
      { id: 'table', name: 'Any table', description: 'Rows of any ServiceNow table.', path: 'table/{table}?sysparm_limit={limit}&sysparm_display_value=true', params: [{ name: 'table', label: 'Table name', required: true, hint: 'e.g. sys_user, problem, sn_grc_issue' }], records_path: 'result', key: 'sys_id', title: 'name', status: 'state', dest: D.evidence },
    ] },
  { id: 'salesforce', kind: 'native', provider: 'salesforce', name: 'Salesforce', vendor: 'Salesforce, Inc.', category: 'Business apps', base: '/', verified: true,
    tagline: 'Accounts, cases and users from Salesforce for vendor inventories and access reviews.',
    endpoints: [
      { id: 'accounts', name: 'Accounts', description: 'Account records, e.g. vendors and partners.', path: 'services/data/v59.0/query?q=SELECT+Id,Name,Type,Industry,Website,BillingCountry,LastModifiedDate+FROM+Account+ORDER+BY+LastModifiedDate+DESC+LIMIT+{limit}', records_path: 'records', key: 'Id', title: 'Name', status: 'Type', dest: D.vendors },
      { id: 'contacts', name: 'Contacts', description: 'Contact records with account, title and e-mail.', path: 'services/data/v59.0/query?q=SELECT+Id,Name,Email,Title,Phone,Account.Name,LastModifiedDate+FROM+Contact+ORDER+BY+LastModifiedDate+DESC+LIMIT+{limit}', records_path: 'records', key: 'Id', title: 'Name', status: 'Title', dest: D.vendors },
      { id: 'cases', name: 'Cases', description: 'Support cases, newest first.', path: 'services/data/v59.0/query?q=SELECT+Id,CaseNumber,Subject,Status,Priority,Origin,CreatedDate+FROM+Case+ORDER+BY+CreatedDate+DESC+LIMIT+{limit}', records_path: 'records', key: 'CaseNumber', title: 'Subject', status: 'Status', dest: D.issues },
      { id: 'users', name: 'Users', description: 'Salesforce users with their active flag and last login.', path: 'services/data/v59.0/query?q=SELECT+Id,Name,Username,Email,IsActive,LastLoginDate+FROM+User+ORDER+BY+LastLoginDate+DESC+NULLS+LAST+LIMIT+{limit}', records_path: 'records', key: 'Username', title: 'Name', status: 'IsActive', dest: D.access },
      { id: 'soql', name: 'SOQL query', description: 'Any object through a SOQL query.', path: 'services/data/v59.0/query?q={soql}', params: [{ name: 'soql', label: 'SOQL', required: true, default: 'SELECT Id, Name FROM Contact LIMIT 50' }], records_path: 'records', key: 'Id', title: 'Name', status: 'Status', dest: D.evidence },
    ] },
  { id: 'github', kind: 'native', provider: 'github', name: 'GitHub', vendor: 'GitHub, Inc.', category: 'Engineering', base: 'https://api.github.com/',
    tagline: 'Repositories, Dependabot and code-scanning alerts for secure-development controls.',
    endpoints: [
      { id: 'repos', name: 'Repositories', description: 'Repositories the connected account can access.', path: 'user/repos?per_page={limit}&sort=updated', records_path: '', key: 'full_name', title: 'full_name', status: 'visibility', dest: D.assets },
      { id: 'dependabot', name: 'Dependabot alerts', description: 'Open dependency vulnerabilities of a repository.', path: 'repos/{repo}/dependabot/alerts?per_page={limit}', params: [{ name: 'repo', label: 'Repository', required: true, hint: 'owner/name', raw: true }], records_path: '', key: 'number', title: 'security_advisory.summary', status: 'state', dest: D.vulns },
      { id: 'codescan', name: 'Code scanning alerts', description: 'Static-analysis findings of a repository.', path: 'repos/{repo}/code-scanning/alerts?per_page={limit}', params: [{ name: 'repo', label: 'Repository', required: true, hint: 'owner/name', raw: true }], records_path: '', key: 'number', title: 'rule.description', status: 'state', dest: D.vulns },
      { id: 'issues', name: 'Issues', description: 'Issues of a repository.', path: 'repos/{repo}/issues?per_page={limit}&state=all', params: [{ name: 'repo', label: 'Repository', required: true, hint: 'owner/name', raw: true }], records_path: '', key: 'number', title: 'title', status: 'state', dest: D.issues },
    ] },
  { id: 'okta', kind: 'native', provider: 'okta', name: 'Okta', vendor: 'Okta, Inc.', category: 'Identity', featured: true, base: '/api/v1/',
    tagline: 'Users, groups, applications and system-log events for user access reviews.',
    endpoints: [
      { id: 'users', name: 'Users', description: 'Directory users with status and last login.', path: 'users?limit={limit}', records_path: '', key: 'id', title: 'profile.login', status: 'status', dest: D.access },
      { id: 'groups', name: 'Groups', description: 'Okta groups.', path: 'groups?limit={limit}', records_path: '', key: 'id', title: 'profile.name', status: 'type', dest: D.access },
      { id: 'apps', name: 'Applications', description: 'Applications assigned through Okta.', path: 'apps?limit={limit}', records_path: '', key: 'id', title: 'label', status: 'status', dest: D.assets },
      { id: 'logs', name: 'System log events', description: 'Authentication and administration events.', path: 'logs?limit={limit}&sortOrder=DESCENDING', records_path: '', key: 'uuid', title: 'displayMessage', status: 'outcome.result', dest: D.evidence },
    ] },
  { id: 'zendesk', kind: 'native', provider: 'zendesk', name: 'Zendesk', vendor: 'Zendesk', category: 'Ticketing & ITSM', base: '/api/v2/',
    tagline: 'Support tickets and agents from Zendesk.',
    endpoints: [
      { id: 'tickets', name: 'Tickets', description: 'Tickets, most recently updated first.', path: 'tickets.json?per_page={limit}&sort_by=updated_at&sort_order=desc', records_path: 'tickets', key: 'id', title: 'subject', status: 'status', dest: D.issues },
      { id: 'users', name: 'Users', description: 'Agents and end users.', path: 'users.json?per_page={limit}', records_path: 'users', key: 'id', title: 'name', status: 'role', dest: D.access },
    ] },
  { id: 'pagerduty', kind: 'native', provider: 'pagerduty', name: 'PagerDuty', vendor: 'PagerDuty', category: 'Ticketing & ITSM', base: 'https://api.pagerduty.com/',
    tagline: 'Incidents and services from PagerDuty for incident management.',
    endpoints: [
      { id: 'incidents', name: 'Incidents', description: 'Triggered, acknowledged and resolved incidents.', path: 'incidents?limit={limit}&sort_by=created_at:desc', records_path: 'incidents', key: 'incident_number', title: 'title', status: 'status', dest: D.incidents },
      { id: 'services', name: 'Services', description: 'Technical services and their status.', path: 'services?limit={limit}', records_path: 'services', key: 'id', title: 'name', status: 'status', dest: D.assets },
    ] },
  { id: 'confluence', kind: 'native', provider: 'confluence', name: 'Confluence', vendor: 'Atlassian', category: 'Business apps', base: '/wiki/rest/api/', verified: true,
    tagline: 'Policy and procedure pages from Confluence as control evidence.',
    endpoints: [
      { id: 'pages', name: 'Pages', description: 'Pages of the site, e.g. policies and runbooks.', path: 'content?type=page&limit={limit}', records_path: 'results', key: 'id', title: 'title', status: 'status', dest: D.evidence },
      { id: 'spaces', name: 'Spaces', description: 'Confluence spaces.', path: 'space?limit={limit}', records_path: 'results', key: 'key', title: 'name', status: 'type', dest: D.evidence },
    ] },
  { id: 'bamboohr', kind: 'native', provider: 'bamboohr', name: 'BambooHR', vendor: 'BambooHR', category: 'Identity', base: '/v1/',
    tagline: 'Employee directory for joiner / mover / leaver controls.',
    endpoints: [
      { id: 'employees', name: 'Employee directory', description: 'Active employees with department and job title.', path: 'employees/directory', records_path: 'employees', key: 'id', title: 'displayName', status: 'department', dest: D.access },
    ] },

  // ── No native connector: universal HTTP connector, any credential type ─────
  { id: 'custom', kind: 'generic', provider: 'rest', name: 'Custom API', vendor: 'Any REST API', category: 'Custom', featured: true, multi: true,
    tagline: 'No connector for your system? Connect any REST API with the credential type it needs, then point Risk Cloud at an endpoint.',
    auth: 'Pick the authentication the API uses: ' + AUTH_TYPES.join(', ') + '.', endpoints: [] },
  { id: 'nvd', kind: 'generic', provider: 'rest', name: 'NIST NVD', vendor: 'NIST', category: 'Security', base: 'https://services.nvd.nist.gov', public: true,
    tagline: 'National Vulnerability Database: recently published CVEs with severity. Public API, no credentials.',
    auth: 'Public API. Choose Authentication type "None" (an NVD API key can be added as Header auth: apiKey).',
    endpoints: [
      { id: 'cves', name: 'Recent CVEs', description: 'Latest CVE entries.', url: 'https://services.nvd.nist.gov/rest/json/cves/2.0?resultsPerPage={limit}&startIndex=0', records_path: 'vulnerabilities', key: 'cve.id', title: 'cve.descriptions.value', status: 'cve.vulnStatus', dest: D.vulns },
      { id: 'cves_kw', name: 'CVEs by keyword', description: 'CVE entries mentioning a product or vendor.', url: 'https://services.nvd.nist.gov/rest/json/cves/2.0?keywordSearch={keyword}&resultsPerPage={limit}', params: [{ name: 'keyword', label: 'Keyword', required: true, hint: 'e.g. openssl' }], records_path: 'vulnerabilities', key: 'cve.id', title: 'cve.descriptions.value', status: 'cve.vulnStatus', dest: D.vulns },
    ] },
  { id: 'epss', kind: 'generic', provider: 'rest', name: 'FIRST EPSS', vendor: 'FIRST.org', category: 'Security', base: 'https://api.first.org', public: true,
    tagline: 'Exploit Prediction Scoring System: probability that a CVE is exploited. Public API, no credentials.',
    auth: 'Public API. Choose Authentication type "None".',
    endpoints: [
      { id: 'scores', name: 'EPSS scores', description: 'CVEs with an exploit probability above 90%.', url: 'https://api.first.org/data/v1/epss?epss-gt=0.9&limit={limit}', records_path: 'data', key: 'cve', title: 'cve', status: 'epss', dest: D.vulns },
    ] },
  { id: 'tenable', kind: 'generic', provider: 'rest', name: 'Tenable', vendor: 'Tenable, Inc.', category: 'Security', base: 'https://cloud.tenable.com',
    tagline: 'Assets and vulnerabilities from Tenable Vulnerability Management.',
    auth: 'Header auth. Header X-ApiKeys with the value accessKey=…;secretKey=…',
    endpoints: [
      { id: 'vulns', name: 'Vulnerabilities', description: 'Vulnerability workbench.', url: 'https://cloud.tenable.com/workbenches/vulnerabilities', records_path: 'vulnerabilities', key: 'plugin_id', title: 'plugin_name', status: 'severity', dest: D.vulns },
      { id: 'assets', name: 'Assets', description: 'Scanned assets.', url: 'https://cloud.tenable.com/assets', records_path: 'assets', key: 'id', title: 'fqdn', status: 'has_agent', dest: D.assets },
    ] },
  { id: 'crowdstrike', kind: 'generic', provider: 'rest', name: 'CrowdStrike Falcon', vendor: 'CrowdStrike', category: 'Security', base: 'https://api.crowdstrike.com',
    tagline: 'Detections and hosts from the Falcon platform.',
    auth: 'OAuth 2.0 client credentials. Token URL https://api.crowdstrike.com/oauth2/token with the API client ID and secret.',
    endpoints: [
      { id: 'alerts', name: 'Alerts', description: 'Latest alert IDs and details.', url: 'https://api.crowdstrike.com/alerts/queries/alerts/v2?limit={limit}', records_path: 'resources', key: 'composite_id', title: 'display_name', status: 'status', dest: D.incidents },
      { id: 'hosts', name: 'Hosts', description: 'Managed endpoints.', url: 'https://api.crowdstrike.com/devices/queries/devices/v1?limit={limit}', records_path: 'resources', key: 'device_id', title: 'hostname', status: 'status', dest: D.assets },
    ] },
  { id: 'sentinelone', kind: 'generic', provider: 'rest', name: 'SentinelOne', vendor: 'SentinelOne', category: 'Security', base: 'https://<console>.sentinelone.net',
    tagline: 'Threats and agents from the Singularity console.',
    auth: 'Header auth. Header Authorization with the value ApiToken <token>.',
    endpoints: [
      { id: 'threats', name: 'Threats', description: 'Detected threats.', url: 'https://{console}.sentinelone.net/web/api/v2.1/threats?limit={limit}', params: [{ name: 'console', label: 'Console name', required: true, hint: 'usea1-acme', raw: true }], records_path: 'data', key: 'id', title: 'threatInfo.threatName', status: 'threatInfo.incidentStatus', dest: D.incidents },
    ] },
  { id: 'entra', kind: 'generic', provider: 'rest', name: 'Microsoft Entra ID', vendor: 'Microsoft', category: 'Identity', base: 'https://graph.microsoft.com',
    tagline: 'Users and groups through Microsoft Graph for access certification.',
    auth: 'Azure OAuth 2.0 (client credentials). Tenant ID, application (client) ID and secret of an app registration with User.Read.All.',
    endpoints: [
      { id: 'users', name: 'Users', description: 'Directory users.', url: 'https://graph.microsoft.com/v1.0/users?$top={limit}&$select=id,displayName,userPrincipalName,accountEnabled,department,jobTitle', records_path: 'value', key: 'userPrincipalName', title: 'displayName', status: 'accountEnabled', dest: D.access },
      { id: 'groups', name: 'Groups', description: 'Security and Microsoft 365 groups.', url: 'https://graph.microsoft.com/v1.0/groups?$top={limit}', records_path: 'value', key: 'id', title: 'displayName', status: 'securityEnabled', dest: D.access },
    ] },
  { id: 'knowbe4', kind: 'generic', provider: 'rest', name: 'KnowBe4', vendor: 'KnowBe4', category: 'Security', base: 'https://us.api.knowbe4.com',
    tagline: 'Security-awareness training status and phishing results.',
    auth: 'Header auth. Header Authorization with the value Bearer <reporting API token>.',
    endpoints: [
      { id: 'users', name: 'Users and risk scores', description: 'Users with current risk score.', url: 'https://us.api.knowbe4.com/v1/users?per_page={limit}', records_path: '', key: 'id', title: 'email', status: 'status', dest: D.access },
      { id: 'enrollments', name: 'Training enrollments', description: 'Training campaign enrollments and completion.', url: 'https://us.api.knowbe4.com/v1/training/enrollments?per_page={limit}', records_path: '', key: 'enrollment_id', title: 'module_name', status: 'status', dest: D.evidence },
    ] },
];
const SCHEDULES = [
  { id: '15min', label: 'Every 15 minutes', input: { time_unit: 'minutes', trigger_every: '15' } },
  { id: 'hourly', label: 'Every hour', input: { time_unit: 'hours', trigger_every: '1' } },
  { id: 'daily', label: 'Once per day', input: { time_unit: 'hours', trigger_every: '24' } },
  { id: 'weekly', label: 'Once per week', input: { time_unit: 'hours', trigger_every: '168' } },
];
module.exports = { CATALOG, SCHEDULES, AUTH_TYPES };
