'use strict';
// Input schema of the Scheduler trigger for minute / hour intervals. A recipe saved through the API without it loses
// trigger_every, and the trigger then fires every 5 minutes whatever the interval that was asked.
const clockSchema = unit => [
  { control_type: 'integer', default: '5', enforce_template_mode: true, extends_schema: true, hint: 'Define repeating schedule. Enter whole numbers only.', label: 'Trigger every', name: 'trigger_every', optional: false, suffix: { text: unit }, type: 'string' },
  { control_type: 'select', extends_schema: false, label: 'Timezone', name: 'timezone', optional: true, pick_list: 'timezone_id_global_pick_list', pick_list_connection_less: true, type: 'string' },
  { control_type: 'date_time', enforce_template_mode: true, extends_schema: true, label: 'Start after', name: 'start_after', optional: true, parse_output: 'date_time_conversion', since_field: true, type: 'date_time', ignore_timezone: true, render_input: 'date_time_conversion' }];
module.exports = { clockSchema };
