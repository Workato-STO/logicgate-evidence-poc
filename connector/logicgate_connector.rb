{
  title: 'LogicGate Risk Cloud',

  # Mock of the LogicGate Risk Cloud API (applications, workflows, records) for the Risk Cloud Integration Hub demo.
  # Two modes: "Embedded demo data" answers from the demo tenant embedded in the connector (no network), "Risk Cloud API"
  # calls a Risk Cloud instance (the demo app's /api/logicgate) through its base URL.
  connection: {
    fields: [
      { name: 'base_url', label: 'Risk Cloud base URL', optional: true,
        hint: 'Leave blank to run on the embedded demo tenant (Meridian Financial Group). Set it to a Risk Cloud instance, e.g. https://acme.logicgate.com, to write records live.' },
      { name: 'api_key', label: 'API access key', control_type: 'password', optional: true, hint: 'Risk Cloud > Profile > Access key. Any value works for the demo tenant.' }
    ],
    authorization: {
      type: 'custom_auth',
      apply: lambda do |connection|
        headers('Authorization' => "Bearer #{connection['api_key']}", 'Accept' => 'application/json')
      end
    },
    base_uri: lambda do |connection|
      connection['base_url'].presence ? connection['base_url'].to_s.gsub(%r{/+$}, '') + '/api/logicgate/' : 'https://demo.logicgate.invalid/api/logicgate/'
    end
  },

  test: lambda do |connection|
    connection['base_url'].present? ? get('ping') : { ok: true, mode: 'embedded demo tenant' }
  end,

  methods: {
    live: lambda do |connection|
      connection['base_url'].present?
    end,

    seed: lambda do
      parse_json('{"applications":[{"id":"app-itrm","name":"IT Risk Management","color":"#00A3DE","workflows":[{"id":"wf-itrm-issues","name":"Issues & Findings","prefix":"ISS"},{"id":"wf-itrm-risks","name":"Risk Register","prefix":"RSK"},{"id":"wf-itrm-assets","name":"Asset Inventory","prefix":"AST"}]},{"id":"app-tprm","name":"Third-Party Risk Management","color":"#7A5AF8","workflows":[{"id":"wf-tprm-vendors","name":"Vendor Inventory","prefix":"VND"},{"id":"wf-tprm-assess","name":"Vendor Assessments","prefix":"VAS"}]},{"id":"app-ctrl","name":"Controls Compliance","color":"#12B76A","workflows":[{"id":"wf-ctrl-evidence","name":"Control Evidence","prefix":"EVD"},{"id":"wf-ctrl-access","name":"User Access Reviews","prefix":"UAR"}]},{"id":"app-inc","name":"Incident Management","color":"#F79009","workflows":[{"id":"wf-inc-incidents","name":"Security Incidents","prefix":"INC"}]},{"id":"app-vuln","name":"Vulnerability Management","color":"#F04438","workflows":[{"id":"wf-vuln-findings","name":"Vulnerability Findings","prefix":"VUL"}]}],"records":[{"id":"RSK-1042","application":"IT Risk Management","workflow":"Risk Register","title":"Unsupported database engine on payments ledger","status":"In Mitigation","source":"Risk Cloud","external_id":null,"owner":"Priya Raman","updated_at":"2026-11-14T16:20:00Z"},{"id":"RSK-1038","application":"IT Risk Management","workflow":"Risk Register","title":"Single region deployment for customer portal","status":"Assessment","source":"Risk Cloud","external_id":null,"owner":"Marcus Lee","updated_at":"2026-11-13T09:02:00Z"},{"id":"VND-0311","application":"Third-Party Risk Management","workflow":"Vendor Inventory","title":"Northwind Payroll Services","status":"Active","source":"Risk Cloud","external_id":null,"owner":"Dana Whitfield","updated_at":"2026-11-12T18:45:00Z"},{"id":"EVD-2207","application":"Controls Compliance","workflow":"Control Evidence","title":"SOC 2 CC6.1 \\u2013 quarterly access review sign-off","status":"Collected","source":"Risk Cloud","external_id":null,"owner":"Dana Whitfield","updated_at":"2026-11-10T14:11:00Z"},{"id":"INC-0087","application":"Incident Management","workflow":"Security Incidents","title":"Phishing campaign targeting treasury team","status":"Contained","source":"Risk Cloud","external_id":null,"owner":"Marcus Lee","updated_at":"2026-11-09T11:30:00Z"}]}')
    end,

    # Value at a dotted path ("fields.status.name"); arrays are followed through their first element.
    dig: lambda do |row, path|
      path.to_s.split('.').reject(&:blank?).inject(row) do |cur, key|
        cur = cur.first if cur.is_a?(Array)
        cur.is_a?(Hash) ? cur[key] : nil
      end
    end,

    first_present: lambda do |row, paths|
      paths.map { |p| call(:dig, row, p) }.find { |v| v.present? && !v.is_a?(Hash) && !v.is_a?(Array) }
    end,

    prefix_for: lambda do |application, workflow|
      app = (call(:seed)['applications'] || []).find { |a| a['name'] == application || a['id'] == application } || {}
      wf = (app['workflows'] || []).find { |w| w['name'] == workflow || w['id'] == workflow } || {}
      wf['prefix'] || 'REC'
    end,

    csv_cell: lambda do |v|
      t = v.nil? ? '' : v.to_s
      t =~ /[",\r\n]/ ? '"' + t.gsub('"', '""') + '"' : t
    end,

    # Leaf value for a CSV cell: reference fields ({display_value, value}) and nested objects are reduced to a readable value.
    leaf: lambda do |v|
      if v.is_a?(Hash)
        (v['display_value'].presence || v['displayName'] || v['name'] || v['value'] || v['login'] || v.to_json).to_s
      elsif v.is_a?(Array)
        v.map { |x| x.is_a?(Hash) ? (x['display_value'] || x['name'] || x['value'] || x.to_json) : x }.join('; ')
      else
        v
      end
    end,

    evidence_id: lambda do |file_name, at|
      'EVD-' + ((file_name.to_s + at.to_s).each_byte.inject(11) { |a, b| (a * 31 + b) % 900_000 } + 100_000).to_s
    end,

    # Scalar top-level (and one level nested) values of a source row, as label/value pairs.
    attributes: lambda do |row|
      out = []
      (row.is_a?(Hash) ? row : {}).each do |k, v|
        if v.is_a?(Hash)
          v.each do |k2, v2|
            if v2.is_a?(Hash)
              leaf = v2['displayName'] || v2['name'] || v2['display_value'] || v2['value'] || v2['key']
              out << { 'name' => "#{k}.#{k2}", 'value' => leaf.to_s } if leaf.present? && !leaf.is_a?(Hash) && !leaf.is_a?(Array)
            elsif !v2.is_a?(Array) && v2.present?
              out << { 'name' => "#{k}.#{k2}", 'value' => v2.to_s }
            end
          end
        elsif !v.is_a?(Array) && !v.nil? && v.to_s != ''
          out << { 'name' => k.to_s, 'value' => v.to_s }
        end
      end
      out.select { |a| a['value'].length <= 300 }.first(24)
    end
  },

  object_definitions: {
    record: {
      fields: lambda do
        [
          { name: 'id', label: 'Record ID' }, { name: 'external_id', label: 'External ID' }, { name: 'title' }, { name: 'status' },
          { name: 'application' }, { name: 'workflow' }, { name: 'source' }, { name: 'owner' }, { name: 'updated_at', label: 'Updated at' },
          { name: 'attributes', type: 'array', of: 'object', properties: [{ name: 'name' }, { name: 'value' }] }
        ]
      end
    }
  },

  actions: {
    import_records: {
      title: 'Import records from a source system',
      subtitle: 'Create or update Risk Cloud records from a source payload',
      description: lambda do |input|
        "Import <span class='provider'>records</span> into <span class='provider'>#{input['workflow'] || 'a Risk Cloud workflow'}</span>"
      end,
      help: 'Takes the JSON answer of any source endpoint, finds the list of rows in it and upserts one Risk Cloud record per row (matched on the external ID).',
      input_fields: lambda do
        [
          { name: 'application', label: 'Application', control_type: 'select', pick_list: 'applications', optional: false,
            toggle_hint: 'Select from list', toggle_field: { name: 'application', label: 'Application name', type: 'string', control_type: 'text', toggle_hint: 'Enter name' } },
          { name: 'workflow', label: 'Workflow', optional: false, hint: 'Workflow of the application that receives the records, e.g. Issues & Findings.' },
          { name: 'source', label: 'Source system', optional: false, hint: 'Shown on each record, e.g. Jira.' },
          { name: 'payload', label: 'Source payload (JSON)', control_type: 'text-area', optional: false, hint: 'Raw JSON body returned by the source endpoint.' },
          { name: 'records_path', label: 'Records path', optional: true, hint: 'Dotted path of the list inside the payload, e.g. issues or data.items. Blank when the payload is the list itself.' },
          { name: 'key_field', label: 'External ID field', optional: true, hint: 'Dotted path of the unique ID in each row. Defaults to id / key / sys_id / Id.' },
          { name: 'title_field', label: 'Title field', optional: true, hint: 'Dotted path, e.g. fields.summary.' },
          { name: 'status_field', label: 'Status field', optional: true, hint: 'Dotted path, e.g. fields.status.name.' },
          { name: 'limit', label: 'Maximum records', type: 'integer', control_type: 'integer', optional: true, default: 50 }
        ]
      end,
      execute: lambda do |connection, input|
        raw = input['payload']
        data = raw.is_a?(String) ? (raw.strip == '' ? [] : parse_json(raw)) : raw
        data = parse_json(data) if data.is_a?(String) && data.strip.start_with?('{', '[')
        rows = input['records_path'].present? ? call(:dig, data, input['records_path']) : data
        if rows.is_a?(Hash)
          list = rows.values.find { |v| v.is_a?(Array) }
          rows = list || [rows]
        end
        rows = Array.wrap(rows).select { |r| r.is_a?(Hash) }
        received = rows.length
        rows = rows.first((input['limit'].presence || 50).to_i)
        prefix = call(:prefix_for, input['application'], input['workflow'])
        now = Time.now.utc.strftime('%Y-%m-%dT%H:%M:%SZ')
        records = rows.each_with_index.map do |row, i|
          ext = call(:first_present, row, [input['key_field'], 'id', 'key', 'sys_id', 'Id', 'number', 'uuid', 'guid'].compact) || "row-#{i + 1}"
          title = call(:first_present, row, [input['title_field'], 'title', 'name', 'summary', 'short_description', 'Name', 'Subject', 'subject', 'displayName', 'login', 'description'].compact) || ext
          status = call(:first_present, row, [input['status_field'], 'status', 'state', 'Status', 'priority'].compact)
          num = ext.to_s.each_byte.inject(7) { |a, b| (a * 31 + b) % 9000 } + 1000
          {
            'id' => "#{prefix}-#{num}", 'external_id' => ext.to_s, 'title' => title.to_s[0, 200], 'status' => (status.nil? ? 'New' : status.to_s),
            'application' => input['application'], 'workflow' => input['workflow'], 'source' => input['source'], 'owner' => 'Integration Hub',
            'updated_at' => now, 'attributes' => call(:attributes, row)
          }
        end
        result = { 'application' => input['application'], 'workflow' => input['workflow'], 'source' => input['source'], 'received' => received,
                   'imported' => records.length, 'imported_at' => now, 'records' => records }
        if call(:live, connection)
          post('records/import', result)
        else
          result
        end
      end,
      output_fields: lambda do |object_definitions|
        [
          { name: 'application' }, { name: 'workflow' }, { name: 'source' },
          { name: 'received', type: 'integer' }, { name: 'imported', type: 'integer' }, { name: 'imported_at' },
          { name: 'records', type: 'array', of: 'object', properties: object_definitions['record'] }
        ]
      end,
      sample_output: lambda do
        { application: 'IT Risk Management', workflow: 'Issues & Findings', source: 'Jira', received: 1, imported: 1,
          records: [{ id: 'ISS-4821', external_id: 'SEC-101', title: 'Rotate exposed API key', status: 'To Do' }] }
      end
    },

    upload_evidence: {
      title: 'Upload evidence file to a control test',
      subtitle: 'Attach a CSV evidence file to a Risk Cloud control test',
      description: lambda do |input|
        "Upload <span class='provider'>evidence</span> to control test <span class='provider'>#{input['control_test'] || 'in Risk Cloud'}</span>"
      end,
      help: 'Stores one evidence CSV on a continuous control test. Risk Cloud runs the pass / fail logic on the file; this action only delivers it.',
      input_fields: lambda do
        [
          { name: 'control_test', label: 'Control test', optional: false, hint: 'Name of the control test(s) the evidence supports, e.g. Privileged account MFA.' },
          { name: 'source', label: 'Source system', optional: false, hint: 'Shown on the evidence, e.g. Okta.' },
          { name: 'file_name', label: 'File name', optional: false },
          { name: 'csv', label: 'CSV content', control_type: 'text-area', optional: false, hint: 'Header row plus one row per record.' },
          { name: 'period', label: 'Review period', optional: true, hint: 'e.g. 2026-11-01 to 2026-11-30 (US Central).' },
          { name: 'notes', label: 'Collection notes', optional: true }
        ]
      end,
      execute: lambda do |connection, input|
        now = Time.now.utc.strftime('%Y-%m-%dT%H:%M:%SZ')
        csv = input['csv'].to_s
        lines = csv.split(/\r?\n/).reject(&:blank?)
        result = { 'evidence_id' => call(:evidence_id, input['file_name'], now), 'control_test' => input['control_test'], 'source' => input['source'],
                   'file_name' => input['file_name'], 'period' => input['period'], 'notes' => input['notes'], 'row_count' => [lines.length - 1, 0].max,
                   'columns' => lines.first.to_s, 'size_bytes' => csv.bytesize, 'sha256' => csv.encode_sha256.encode_hex, 'received_at' => now, 'csv' => csv }
        call(:live, connection) ? post('evidence', result) : result
      end,
      output_fields: lambda do
        [
          { name: 'evidence_id', label: 'Evidence ID' }, { name: 'control_test' }, { name: 'source' }, { name: 'file_name' }, { name: 'period' }, { name: 'notes' },
          { name: 'row_count', type: 'integer' }, { name: 'columns' }, { name: 'size_bytes', type: 'integer' }, { name: 'sha256', label: 'SHA-256' },
          { name: 'received_at' }, { name: 'csv', label: 'CSV content' }
        ]
      end,
      sample_output: lambda do
        { evidence_id: 'EVD-482113', control_test: 'Privileged account MFA', source: 'Okta', file_name: 'okta_user_access_2026-12-01.csv', row_count: 9 }
      end
    },

    attach_evidence_file: {
      title: 'Attach supporting file to evidence',
      subtitle: 'Attach a downloaded document (for example a test plan PDF) to an evidence record',
      description: lambda do |input|
        "Attach <span class='provider'>#{input['file_name'] || 'a file'}</span> to evidence in <span class='provider'>Risk Cloud</span>"
      end,
      help: 'Stores a file downloaded from the source system next to the evidence CSV and checks it against the size and SHA-256 hash reported by the source.',
      input_fields: lambda do
        [
          { name: 'control_test', label: 'Control test', optional: false, hint: 'Name of the control test(s) the evidence supports, e.g. Privileged account MFA.' },
          { name: 'source', label: 'Source system', optional: false },
          { name: 'record_ref', label: 'Source record', optional: false, hint: 'Record the file belongs to, e.g. CHG0030001.' },
          { name: 'file_name', label: 'File name', optional: false },
          { name: 'content_type', label: 'Content type', optional: true },
          { name: 'content', label: 'File content', optional: false, hint: 'Binary content of the file.' },
          { name: 'expected_sha256', label: 'Expected SHA-256', optional: true, hint: 'Hash reported by the source system.' },
          { name: 'expected_size', label: 'Expected size (bytes)', optional: true }
        ]
      end,
      execute: lambda do |connection, input|
        content = input['content'].to_s
        sha = content.encode_sha256.encode_hex
        size = content.bytesize
        now = Time.now.utc.strftime('%Y-%m-%dT%H:%M:%SZ')
        intact = (input['expected_sha256'].blank? || input['expected_sha256'].to_s.downcase == sha) && (input['expected_size'].blank? || input['expected_size'].to_i == size)
        result = { 'attachment_id' => call(:evidence_id, input['file_name'], input['record_ref']).sub('EVD', 'ATT'), 'control_test' => input['control_test'], 'source' => input['source'],
                   'record_ref' => input['record_ref'], 'file_name' => input['file_name'], 'content_type' => input['content_type'], 'size_bytes' => size, 'sha256' => sha,
                   'expected_sha256' => input['expected_sha256'], 'intact' => intact, 'received_at' => now, 'content_base64' => content.encode_base64 }
        call(:live, connection) ? post('evidence/attachments', result) : result
      end,
      output_fields: lambda do
        [
          { name: 'attachment_id', label: 'Attachment ID' }, { name: 'control_test' }, { name: 'source' }, { name: 'record_ref', label: 'Source record' }, { name: 'file_name' },
          { name: 'content_type' }, { name: 'size_bytes', type: 'integer' }, { name: 'sha256', label: 'SHA-256' }, { name: 'expected_sha256', label: 'Expected SHA-256' },
          { name: 'intact', type: 'boolean', label: 'Matches the source hash and size' }, { name: 'received_at' }, { name: 'content_base64', label: 'Content (Base64)' }
        ]
      end
    },

    collect_evidence: {
      title: 'Collect evidence from an API answer',
      subtitle: 'Turn the JSON answer of any endpoint into an evidence CSV on a control test',
      description: lambda do |input|
        "Collect <span class='provider'>#{input['title'] || 'evidence'}</span> into <span class='provider'>Risk Cloud</span>"
      end,
      help: 'Used by evidence requests built by the Risk Cloud AI agent: takes the raw JSON answer of the endpoint the agent chose, finds the rows and writes one CSV row per record with the requested columns.',
      input_fields: lambda do
        [
          { name: 'title', label: 'Evidence request', optional: false, hint: 'e.g. ServiceNow P1 incidents open for more than 7 days.' },
          { name: 'control_test', label: 'Control test', optional: true, hint: 'Control test the evidence supports, when there is one.' },
          { name: 'source', label: 'Source system', optional: false },
          { name: 'payload', label: 'Source payload (JSON)', control_type: 'text-area', optional: false },
          { name: 'records_path', label: 'Records path', optional: true, hint: 'Dotted path of the list inside the payload, e.g. result. Blank when the payload is the list itself.' },
          { name: 'columns', label: 'Columns', optional: true, hint: 'Comma-separated dotted paths, e.g. number,short_description,assigned_to. Blank = every field of the first row.' },
          { name: 'file_prefix', label: 'File name prefix', optional: true, hint: 'The collection date is appended.' },
          { name: 'requested_by', label: 'Requested by', optional: true }
        ]
      end,
      execute: lambda do |connection, input|
        raw = input['payload']
        data = raw.is_a?(String) ? (raw.strip == '' ? [] : parse_json(raw)) : raw
        data = parse_json(data) if data.is_a?(String) && data.strip.start_with?('{', '[')
        rows = input['records_path'].present? ? call(:dig, data, input['records_path']) : data
        rows = (rows.values.find { |v| v.is_a?(Array) } || [rows]) if rows.is_a?(Hash)
        rows = Array.wrap(rows).select { |r| r.is_a?(Hash) }
        cols = input['columns'].to_s.split(',').map(&:strip).reject(&:blank?)
        cols = (rows.first || {}).keys if cols.empty?
        lines = [cols.map { |c| call(:csv_cell, c) }.join(',')] +
                rows.map { |r| cols.map { |c| call(:csv_cell, call(:leaf, call(:dig, r, c))) }.join(',') }
        csv = lines.join("\n") + "\n"
        now = Time.now.utc
        file = "#{(input['file_prefix'].presence || input['title']).to_s.downcase.gsub(/[^a-z0-9]+/, '_').gsub(/^_|_$/, '')}_#{now.strftime('%Y-%m-%d')}.csv"
        result = { 'evidence_id' => call(:evidence_id, file, now.to_s), 'title' => input['title'], 'control_test' => input['control_test'].presence || 'Ad hoc evidence request',
                   'source' => input['source'], 'file_name' => file, 'row_count' => rows.length, 'columns' => cols.join(','), 'size_bytes' => csv.bytesize,
                   'sha256' => csv.encode_sha256.encode_hex, 'requested_by' => input['requested_by'], 'received_at' => now.strftime('%Y-%m-%dT%H:%M:%SZ'), 'csv' => csv }
        call(:live, connection) ? post('evidence', result) : result
      end,
      output_fields: lambda do
        [
          { name: 'evidence_id', label: 'Evidence ID' }, { name: 'title' }, { name: 'control_test' }, { name: 'source' }, { name: 'file_name' },
          { name: 'row_count', type: 'integer' }, { name: 'columns' }, { name: 'size_bytes', type: 'integer' }, { name: 'sha256', label: 'SHA-256' },
          { name: 'requested_by' }, { name: 'received_at' }, { name: 'csv', label: 'CSV content' }
        ]
      end
    },

    report_collection_failure: {
      title: 'Report failed evidence collection',
      subtitle: 'Flag a control test whose evidence could not be collected',
      description: lambda do |input|
        "Report failed <span class='provider'>evidence collection</span> for <span class='provider'>#{input['control_test'] || 'a control test'}</span>"
      end,
      help: 'Marks the control test as "evidence not collected" with the error returned by the source system, so the customer is asked to reconnect.',
      input_fields: lambda do
        [
          { name: 'control_test', label: 'Control test', optional: false }, { name: 'source', label: 'Source system', optional: false },
          { name: 'error_message', label: 'Error message', control_type: 'text-area', optional: false }
        ]
      end,
      execute: lambda do |connection, input|
        msg = input['error_message'].to_s
        cause = if msg =~ /401|Unauthorized|invalid.?token|E0000011|not authenticated|invalid_client/i then 'credential_revoked'
                elsif msg =~ /403|Forbidden|E0000006/i then 'insufficient_scope'
                elsif msg =~ /429|rate limit|E0000047/i then 'rate_limited'
                else 'source_error' end
        result = { 'alert_id' => call(:evidence_id, input['control_test'], Time.now.to_s).sub('EVD', 'ALR'), 'control_test' => input['control_test'], 'source' => input['source'],
                   'cause' => cause, 'reconnect_required' => %w[credential_revoked insufficient_scope].include?(cause), 'error_message' => msg[0, 600],
                   'reported_at' => Time.now.utc.strftime('%Y-%m-%dT%H:%M:%SZ') }
        call(:live, connection) ? post('evidence/failures', result) : result
      end,
      output_fields: lambda do
        [
          { name: 'alert_id', label: 'Alert ID' }, { name: 'control_test' }, { name: 'source' }, { name: 'cause' },
          { name: 'reconnect_required', type: 'boolean' }, { name: 'error_message' }, { name: 'reported_at' }
        ]
      end
    },

    list_applications: {
      title: 'List applications and workflows',
      subtitle: 'Applications of the Risk Cloud tenant with their workflows',
      execute: lambda do |connection, _input|
        call(:live, connection) ? get('applications') : { 'applications' => call(:seed)['applications'] }
      end,
      output_fields: lambda do
        [{ name: 'applications', type: 'array', of: 'object', properties: [
          { name: 'id' }, { name: 'name' },
          { name: 'workflows', type: 'array', of: 'object', properties: [{ name: 'id' }, { name: 'name' }, { name: 'prefix' }] }
        ] }]
      end
    },

    search_records: {
      title: 'Search records',
      subtitle: 'Records of a Risk Cloud workflow',
      input_fields: lambda do
        [
          { name: 'application', control_type: 'select', pick_list: 'applications', optional: true },
          { name: 'workflow', optional: true }, { name: 'query', label: 'Search text', optional: true }
        ]
      end,
      execute: lambda do |connection, input|
        if call(:live, connection)
          get('records').params(input.compact)
        else
          rows = call(:seed)['records'] || []
          rows = rows.select { |r| r['application'] == input['application'] } if input['application'].present?
          rows = rows.select { |r| r['workflow'] == input['workflow'] } if input['workflow'].present?
          rows = rows.select { |r| r['title'].to_s.downcase.include?(input['query'].to_s.downcase) } if input['query'].present?
          { 'records' => rows, 'count' => rows.length }
        end
      end,
      output_fields: lambda do |object_definitions|
        [{ name: 'count', type: 'integer' }, { name: 'records', type: 'array', of: 'object', properties: object_definitions['record'] }]
      end
    }
  },

  pick_lists: {
    control_tests: lambda do
      [['Deprovisioning & dormant accounts', 'Deprovisioning & dormant accounts'], ['Privileged account MFA', 'Privileged account MFA'],
       ['Change management authorization', 'Change management authorization']]
    end,

    applications: lambda do
      (parse_json('{"applications":[{"id":"app-itrm","name":"IT Risk Management","color":"#00A3DE","workflows":[{"id":"wf-itrm-issues","name":"Issues & Findings","prefix":"ISS"},{"id":"wf-itrm-risks","name":"Risk Register","prefix":"RSK"},{"id":"wf-itrm-assets","name":"Asset Inventory","prefix":"AST"}]},{"id":"app-tprm","name":"Third-Party Risk Management","color":"#7A5AF8","workflows":[{"id":"wf-tprm-vendors","name":"Vendor Inventory","prefix":"VND"},{"id":"wf-tprm-assess","name":"Vendor Assessments","prefix":"VAS"}]},{"id":"app-ctrl","name":"Controls Compliance","color":"#12B76A","workflows":[{"id":"wf-ctrl-evidence","name":"Control Evidence","prefix":"EVD"},{"id":"wf-ctrl-access","name":"User Access Reviews","prefix":"UAR"}]},{"id":"app-inc","name":"Incident Management","color":"#F79009","workflows":[{"id":"wf-inc-incidents","name":"Security Incidents","prefix":"INC"}]},{"id":"app-vuln","name":"Vulnerability Management","color":"#F04438","workflows":[{"id":"wf-vuln-findings","name":"Vulnerability Findings","prefix":"VUL"}]}],"records":[{"id":"RSK-1042","application":"IT Risk Management","workflow":"Risk Register","title":"Unsupported database engine on payments ledger","status":"In Mitigation","source":"Risk Cloud","external_id":null,"owner":"Priya Raman","updated_at":"2026-11-14T16:20:00Z"},{"id":"RSK-1038","application":"IT Risk Management","workflow":"Risk Register","title":"Single region deployment for customer portal","status":"Assessment","source":"Risk Cloud","external_id":null,"owner":"Marcus Lee","updated_at":"2026-11-13T09:02:00Z"},{"id":"VND-0311","application":"Third-Party Risk Management","workflow":"Vendor Inventory","title":"Northwind Payroll Services","status":"Active","source":"Risk Cloud","external_id":null,"owner":"Dana Whitfield","updated_at":"2026-11-12T18:45:00Z"},{"id":"EVD-2207","application":"Controls Compliance","workflow":"Control Evidence","title":"SOC 2 CC6.1 \\u2013 quarterly access review sign-off","status":"Collected","source":"Risk Cloud","external_id":null,"owner":"Dana Whitfield","updated_at":"2026-11-10T14:11:00Z"},{"id":"INC-0087","application":"Incident Management","workflow":"Security Incidents","title":"Phishing campaign targeting treasury team","status":"Contained","source":"Risk Cloud","external_id":null,"owner":"Marcus Lee","updated_at":"2026-11-09T11:30:00Z"}]}')['applications'] || []).map { |a| [a['name'], a['name']] }
    end
  }
}
