// Single source of truth for the rules file format. The validator, the UI
// dropdowns, the history diff and the "Start with AI" prompt all read from here.
// Change a rule type in this file only.

export const SCHEMA_VERSION = 2;

export const FREQUENCIES = [
  {
    value: 'every_week',
    label: 'Every week',
    hint: 'May serve every service. Rest rules do not apply.',
  },
  {
    value: 'every_other_week',
    label: 'Every other week',
    hint: 'Alternates services, starting opposite the last service of the previous month.',
  },
  {
    value: 'once_a_month',
    label: 'Once a month',
    hint: 'At most one service in the month.',
  },
  {
    value: 'twice_a_month',
    label: 'Up to twice a month',
    hint: 'At most two services in the month.',
  },
  {
    value: 'never',
    label: 'Never',
    hint: 'Do not schedule this person in this folder.',
  },
  {
    value: 'no_limit',
    label: 'No limit',
    hint: 'No monthly cap. Rest rules still apply.',
  },
];

export const PAIR_RULES = [
  {
    value: 'never_together',
    label: 'Never together',
    hint: 'Two people must never serve in the same service.',
  },
  {
    value: 'last_resort',
    label: 'Never together except last resort',
    hint: 'Avoid strongly. The scheduler may still pair them if nobody else can fill the role.',
  },
];

export const POSITION_RULES = [
  {
    value: 'never_same_sunday',
    label: 'Never in the same service',
    hint: 'These two positions must not both be filled in the same service.',
  },
];

export const REPLACEMENT_WHEN = [
  {
    value: 'when_available',
    label: 'When available',
    hint: 'Schedule the replacement in place of the person up to the monthly limit when they are free.',
  },
];

export const PREFERENCE_CHOICES = [
  { value: 'avoid', label: 'Avoid', hint: 'Use only when needed.' },
  { value: 'prefer', label: 'Prefer', hint: 'Give a small bonus.' },
];

export const DEFAULT_FREQUENCY = 'once_a_month';

export const TOP_LEVEL_FIELDS = [
  'schemaVersion',
  'folderId',
  'folderName',
  'positions',
  'requiredPositions',
  'slotsPerPosition',
  'defaults',
  'people',
  'pairs',
  'positionRules',
  'replacements',
  'preferences',
];

export const PERSON_FIELDS = [
  'frequency',
  'maxPerMonth',
  'priority',
  'exemptRest',
  'cannotShareSundayWith',
  'defaultPosition',
  'ignoreOtherAssignments',
  'positions',
  'onTeam',
  'note',
];

export function frequencyLabel(value) {
  return (FREQUENCIES.find((f) => f.value === value) || {}).label || value;
}

export function pairRuleLabel(value) {
  return (PAIR_RULES.find((f) => f.value === value) || {}).label || value;
}

export function positionRuleLabel(value) {
  return (POSITION_RULES.find((f) => f.value === value) || {}).label || value;
}

export function preferenceLabel(value) {
  return (PREFERENCE_CHOICES.find((f) => f.value === value) || {}).label || value;
}

// Plain-text description of the exact rules file format. Used in the AI prompt.
export function describeRulesFormat() {
  const lines = [];
  lines.push('The rules file is one JSON object. Use only the field names and values below.');
  lines.push('Any unknown field, unknown person, unknown position or unknown value is rejected.');
  lines.push('');
  lines.push('Top-level fields:');
  lines.push(`- "schemaVersion": must be ${SCHEMA_VERSION}.`);
  lines.push('- "folderId": the Planning Center service type id for this folder (text).');
  lines.push('- "folderName": the folder name (text, for people reading the file).');
  lines.push('- "positions": array of position names used in this folder. Use only the position names listed for this folder.');
  lines.push('- "requiredPositions": array of position names that must be filled in every service.');
  lines.push('- "slotsPerPosition": object from position name to a whole number (1 to 5). Positions not listed need 1 person. Example: {"Vocals": 2}.');
  lines.push('- "defaults": the app-wide default rule object for people who have no personal rule:');
  lines.push('    - "frequency": one of the frequency values below. The usual default is "once_a_month".');
  lines.push('    - "noBackToBack": true or false. true means a person should not serve on two services 7 days apart or less.');
  lines.push('- "people": object keyed by person name. Each value is a personal rule object. People with no entry use "defaults".');
  lines.push('- "pairs": array of pair rule objects:');
  lines.push('    {"people": ["Name A", "Name B"], "rule": "<pair rule>", "note": "optional text"}');
  lines.push('- "positionRules": array of position rule objects:');
  lines.push('    {"rule": "never_same_sunday", "positions": ["Position A", "Position B"], "note": "optional text"}');
  lines.push('- "replacements": array of replacement rule objects:');
  lines.push('    {"for": "Person A", "by": "Person B", "position": "Position name", "when": "when_available", "maxPerMonth": 5, "note": "optional text"}');
  lines.push('    Meaning: schedule "by" in place of "for" in that position, up to maxPerMonth times a month, when "by" is available.');
  lines.push('    "maxPerMonth" is a whole number from 1 to 10. Example: 5 means "by" can replace "for" up to 5 services a month.');
  lines.push('- "preferences": array of soft position preference objects:');
  lines.push('    {"person": "Person name", "position": "Position name", "preference": "avoid" or "prefer", "note": "optional text"}');
  lines.push('');
  lines.push('Personal rule object fields (all optional; omitted fields use "defaults" or false/empty):');
  lines.push('- "frequency": one of the frequency values below.');
  for (const f of FREQUENCIES) lines.push(`    - "${f.value}": ${f.hint}`);
  lines.push('- "maxPerMonth": whole number from 1 to 10, or null. Overrides the monthly cap from "frequency".');
  lines.push('- "priority": true or false. true means schedule this person first when they are available.');
  lines.push('- "exemptRest": true or false. true means the back-to-back rest rule does not apply to this person.');
  lines.push('- "cannotShareSundayWith": array of person names. This person must never serve in the same service as those people.');
  lines.push('- "defaultPosition": a position name from this folder. The scheduler strongly prefers this person in that position when they are scheduled, and does not put them in another position unless needed.');
  lines.push('- "ignoreOtherAssignments": array of text matches such as ["Cabin"]. Each match is checked without case against the team name and position name of the person\'s assignments in other Planning Center services. Matching assignments are skipped in availability and conflict checks, are never shown as conflicts or other commitments, and do not count in previous-month workload. Example: a person with a Cabin team assignment that should not block worship service scheduling has ["Cabin"].');
  lines.push('- "positions": array of position names, or null. Leave null or omit to use the positions this person has on the team in Planning Center. Set it only to override.');
  lines.push('- "onTeam": true or false. Informational only. false means the person is not on the team in Planning Center yet.');
  lines.push('- "note": optional free text. The scheduler ignores this text.');
  lines.push('');
  lines.push('Pair rule values:');
  for (const p of PAIR_RULES) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('Position rule values:');
  for (const p of POSITION_RULES) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('Replacement "when" values:');
  for (const p of REPLACEMENT_WHEN) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('Preference values:');
  for (const p of PREFERENCE_CHOICES) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('');
  lines.push('Rules:');
  lines.push('- Use exact person names from the people lists in this prompt.');
  lines.push('- Use exact position names from the positions list for this folder.');
  lines.push('- Do not add fields that are not listed above.');
  lines.push('- Each person appears once in "people".');
  return lines.join('\n');
}
