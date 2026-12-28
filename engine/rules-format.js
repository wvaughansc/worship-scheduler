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

// Complete worked examples. Every example is a full rules file that passes
// validation for a folder with the neutral placeholder positions and people
// used here (Leader A, Volunteer A and others). The prompt tells the AI to
// keep the same shape and swap in exact names and positions from the real folder.
const EXAMPLE_POSITIONS = [
  'Position A',
  'Position B',
  'Position C',
  'Position D',
  'Position E',
  'Position F',
];
const EXAMPLE_REQUIRED = ['Position A', 'Position B', 'Position C', 'Position D'];
const EXAMPLE_FOLDER_ID = '1000001';
const EXAMPLE_FOLDER_NAME = 'Campus 1 Service';

export function exampleRulesFiles() {
  return [
    {
      name: 'Action (replacement) rule: Volunteer A replaces Leader A when available; Leader A is the default Position A lead',
      rules: {
        schemaVersion: SCHEMA_VERSION,
        folderId: EXAMPLE_FOLDER_ID,
        folderName: EXAMPLE_FOLDER_NAME,
        positions: EXAMPLE_POSITIONS.slice(),
        requiredPositions: EXAMPLE_REQUIRED.slice(),
        slotsPerPosition: { 'Position C': 2 },
        defaults: { frequency: 'once_a_month', noBackToBack: true },
        people: {
          'Leader A': {
            frequency: 'every_week',
            priority: true,
            exemptRest: true,
            defaultPosition: 'Position A',
            note: 'Default Position A lead.',
          },
          'Leader B': {
            frequency: 'every_week',
            priority: true,
            exemptRest: true,
            defaultPosition: 'Position B',
            note: 'Position B lead.',
          },
          'Volunteer A': {
            frequency: 'no_limit',
            maxPerMonth: 5,
            positions: ['Position A', 'Position E'],
            note: 'Fills Position A in place of Leader A up to 5 services a month when available; otherwise fills Position E.',
          },
        },
        pairs: [],
        positionRules: [],
        replacements: [
          {
            for: 'Leader A',
            by: 'Volunteer A',
            position: 'Position A',
            when: 'when_available',
            maxPerMonth: 5,
            note: 'Volunteer A replaces Leader A in Position A when available, up to 5 services a month.',
          },
        ],
        preferences: [],
      },
    },
    {
      name: 'Twice-a-month limits, a last-resort pair rule, a position rule and soft preferences',
      rules: {
        schemaVersion: SCHEMA_VERSION,
        folderId: EXAMPLE_FOLDER_ID,
        folderName: EXAMPLE_FOLDER_NAME,
        positions: EXAMPLE_POSITIONS.slice(),
        requiredPositions: EXAMPLE_REQUIRED.slice(),
        slotsPerPosition: { 'Position C': 2 },
        defaults: { frequency: 'once_a_month', noBackToBack: true },
        people: {
          'Volunteer B': {
            frequency: 'twice_a_month',
            note: 'Position C. Up to twice a month.',
          },
          'Volunteer C': {
            frequency: 'no_limit',
            note: 'Position D.',
          },
          'Volunteer D': {
            frequency: 'twice_a_month',
            maxPerMonth: 2,
            note: 'Position C. Up to twice a month.',
          },
          'Volunteer E': {
            frequency: 'once_a_month',
            maxPerMonth: 2,
            note: 'Position F. Twice a month is the maximum; once is preferable.',
          },
        },
        pairs: [
          {
            people: ['Volunteer C', 'Volunteer B'],
            rule: 'last_resort',
            note: 'Never together except as a last resort.',
          },
        ],
        positionRules: [
          {
            rule: 'never_same_sunday',
            positions: ['Position E', 'Position F'],
            note: 'Position E and Position F never in the same service.',
          },
        ],
        replacements: [],
        preferences: [
          {
            person: 'Volunteer F',
            position: 'Position E',
            preference: 'avoid',
            note: 'Volunteer F is primarily a Position F player.',
          },
        ],
      },
    },
    {
      name: 'Ignore another-service assignment (Volunteer G and their Other Team) plus a hard never-together pair',
      rules: {
        schemaVersion: SCHEMA_VERSION,
        folderId: EXAMPLE_FOLDER_ID,
        folderName: EXAMPLE_FOLDER_NAME,
        positions: EXAMPLE_POSITIONS.slice(),
        requiredPositions: EXAMPLE_REQUIRED.slice(),
        slotsPerPosition: {},
        defaults: { frequency: 'once_a_month', noBackToBack: true },
        people: {
          'Volunteer G': {
            ignoreOtherAssignments: ['Other Team'],
            note: 'Position E preferred. Ignore their Other Team assignment when checking conflicts and workload.',
          },
          'Volunteer H': {
            frequency: 'no_limit',
            note: 'Position D.',
          },
          'Volunteer I': {
            frequency: 'no_limit',
            note: 'Position F.',
          },
        },
        pairs: [
          {
            people: ['Volunteer H', 'Volunteer I'],
            rule: 'never_together',
            note: 'They must never serve in the same service.',
          },
        ],
        positionRules: [],
        replacements: [],
        preferences: [
          {
            person: 'Volunteer G',
            position: 'Position E',
            preference: 'prefer',
            note: '',
          },
        ],
      },
    },
  ];
}

// Plain-text description of the exact rules file format. Used in the AI prompt.
export function describeRulesFormat() {
  const lines = [];
  lines.push('The rules file is one JSON object. Use only the field names and values below.');
  lines.push('Any unknown field, unknown person, unknown position or unknown value is rejected on import.');
  lines.push('Rules belong to this one folder only. They are matched by exact person name (case and extra spaces are ignored) and exact position name from the lists in this prompt.');
  lines.push('How the scheduler uses them: assignments already in Planning Center for the month stay fixed; the scheduler fills the open slots by scoring people from lowest to highest penalty. Hard rules (never, never_together, cannotShareSundayWith, never_same_sunday, blockouts, caps and one person per service) stop a choice; priority, defaultPosition, rotation and preferences change the score.');
  lines.push('');
  lines.push('Top-level fields (include all 12 in the object you return):');
  lines.push(`- "schemaVersion": must be ${SCHEMA_VERSION}.`);
  lines.push('- "folderId": the Planning Center service type id for this folder (text). Must match this folder when imported.');
  lines.push('- "folderName": the folder name (text, for people reading the file).');
  lines.push('- "positions": array of position names used in this folder. Use only the position names listed for this folder. Shadow positions (names with "Shadow") are never scheduled.');
  lines.push('- "requiredPositions": array of position names that must be filled in every service. If the array is omitted, every position in "positions" is required. The checker marks an empty required position as critical.');
  lines.push('- "slotsPerPosition": object from position name to a whole number (1 to 5). Positions not listed need 1 person. Example: {"Position C": 2}.');
  lines.push('- "defaults": the app-wide default rule object for people who have no personal rule:');
  lines.push('    - "frequency": one of the frequency values below. The usual default is "once_a_month".');
  lines.push('    - "noBackToBack": true or false, default true. true means a person should not serve on two services 7 days apart or less. It adds a strong penalty and the checker flags it for people whose frequency is not "every_week" or "every_other_week" and who do not have "exemptRest": true. The check also crosses month boundaries.');
  lines.push('- "people": object keyed by person name. Each value is a personal rule object. People with no entry use "defaults" and have no personal flags.');
  lines.push('- "pairs": array of pair rule objects:');
  lines.push('    {"people": ["Name A", "Name B"], "rule": "<pair rule>", "note": "optional text"}');
  lines.push('    "people" must list two different known people. "never_together" is hard (critical if both are in the same service). "last_resort" adds a very large penalty and the checker marks it for attention; it still allows the pair only when nobody else can fill the role.');
  lines.push('- "positionRules": array of position rule objects:');
  lines.push('    {"rule": "never_same_sunday", "positions": ["Position A", "Position B"], "note": "optional text"}');
  lines.push('    "positions" must list two different positions from this folder. The scheduler does not pick a combination where both positions are filled in one service, and the checker marks it critical if a saved or manual schedule has both.');
  lines.push('- "replacements": array of replacement rule objects. These are the action rules that make the scheduler do something (replace one person with another). See the full explanation and worked examples below:');
  lines.push('    {"for": "Person A", "by": "Person B", "position": "Position name", "when": "when_available", "maxPerMonth": 5, "note": "optional text"}');
  lines.push('- "preferences": array of soft position preference objects:');
  lines.push('    {"person": "Person name", "position": "Position name", "preference": "avoid" or "prefer", "note": "optional text"}');
  lines.push('');
  lines.push('Personal rule object fields (all optional; omitted fields use "defaults" or false/empty):');
  lines.push('- "frequency": one of the frequency values below. It sets the monthly cap and the pattern:');
  for (const f of FREQUENCIES) {
    if (f.value === 'every_week') lines.push(`    - "${f.value}": ${f.hint} Cap: no cap.`);
    else if (f.value === 'every_other_week') lines.push(`    - "${f.value}": ${f.hint} Cap: the number of expected services in the month (about half the services). The rotation is anchored on the last service of the previous month (if the person served it, they are expected on the opposite services); the scheduler strongly prefers them on their expected services and will not schedule them on other services unless you edit the schedule by hand, and the checker flags missed or extra rotation services.`);
    else if (f.value === 'once_a_month') lines.push(`    - "${f.value}": ${f.hint} Cap: 1 service.`);
    else if (f.value === 'twice_a_month') lines.push(`    - "${f.value}": ${f.hint} Cap: 2 services.`);
    else if (f.value === 'never') lines.push(`    - "${f.value}": ${f.hint} The scheduler never picks them (cap 0) and the checker marks any assignment as critical.`);
    else lines.push(`    - "${f.value}": ${f.hint} Cap: no cap.`);
  }
  lines.push('- "maxPerMonth": whole number from 1 to 10, or null. Overrides the monthly cap from "frequency" (for example "once_a_month" with "maxPerMonth": 2 allows 2 services). A person with frequency "never" is still never scheduled. If frequency is "once_a_month" and maxPerMonth is greater than 1, the app shows a warning and uses maxPerMonth.');
  lines.push('- "priority": true or false, default false. true gives a strong score bonus so the scheduler picks this person first when they are available. It does not override caps, blockouts, hard pair rules, "never", or replacement matching.');
  lines.push('- "exemptRest": true or false, default false. true means the back-to-back rest rule (7 days or less, including month boundaries) does not penalize or flag this person. Weekly and every-other-week people are already outside the rest rule.');
  lines.push('- "cannotShareSundayWith": array of person names. This person must never serve in the same service as those people (same hard rule as "never_together"). Names must be known people and not this person.');
  lines.push('- "defaultPosition": a position name from this folder. The scheduler strongly prefers this person in that position when they are scheduled (large score bonus) and avoids putting them in another position unless needed (penalty). The checker marks an assignment outside the default position for attention.');
  lines.push('- "ignoreOtherAssignments": array of text matches such as ["Other Team"]. Each match is checked without case against the team name and position name of the person\'s assignments in OTHER Planning Center service types (assignments in this same folder are never ignored). A match is skipped in availability and conflict checks, is never shown as a conflict or other commitment, and does not count in previous-month workload for this folder. Example: a person with an assignment in a team named "Other Team" that should not block this folder has ["Other Team"].');
  lines.push('- "positions": array of position names, or null. Leave null or omit to use the positions this person has on the team in Planning Center. Set it only to override (for example ["Position A", "Position E"] for someone who fills two roles).');
  lines.push('- "onTeam": true or false. Informational only. false means the person is not on the team in Planning Center yet. The scheduler can only schedule people on the folder team in Planning Center.');
  lines.push('- "note": optional free text (up to 1000 characters). The scheduler ignores this text.');
  lines.push('');
  lines.push('Allowed values for the rule types:');
  lines.push('Pair rule values:');
  for (const p of PAIR_RULES) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('Position rule values:');
  for (const p of POSITION_RULES) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('Replacement rule "when" values:');
  for (const p of REPLACEMENT_WHEN) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('Preference values:');
  for (const p of PREFERENCE_CHOICES) lines.push(`- "${p.value}": ${p.hint}`);
  lines.push('');
  lines.push('Action (replacement) rules: how they work, when they fire and how they interact');
  lines.push('A replacement rule (the "act" or action rule type) tells the scheduler: put person "by" in position "position" on a service instead of person "for" when "by" is available. Field by field:');
  lines.push('- "for" (required): exact person name. The person who normally fills the position and would be replaced.');
  lines.push('- "by" (required): exact person name. The replacement. Must be on this folder\'s team in Planning Center to be scheduled. Must be different from "for".');
  lines.push('- "position" (required): exact position name from this folder\'s positions list.');
  lines.push('- "when" (optional, default "when_available"): the only allowed value is "when_available". It means fire on a service when "by" is free that day (no confirmed blockout and no actual conflict with another service) and still has capacity under their own rule.');
  lines.push('- "maxPerMonth" (optional, default 1): whole number from 1 to 10. The most services this month where "by" may act as the replacement. It counts services where "by" is scheduled in that position in this folder and month, including assignments already in Planning Center and manual edits.');
  lines.push('- "note" (optional): free text for people; the scheduler ignores it.');
  lines.push('When it fires: for each service in date order, before the scheduler fills open slots, replacements are tried in array order. A replacement fires for a service only when all of these are true:');
  lines.push('1. The position is one of this folder\'s positions and "by" is on the team roster and can fill that position (their team positions or their "positions" override).');
  lines.push('2. The service position is open, or is filled only by "for" in Planning Center. If someone else is already fixed in that position, the rule does not fire.');
  lines.push('3. "for" is not already fixed in another position for that same service (then they stay where Planning Center has them).');
  lines.push('4. "by" is not already fixed in another position for that same service.');
  lines.push('5. Fewer than "maxPerMonth" services this month already use "by" in that position (including Planning Center entries for this month).');
  lines.push('6. "by" still has room under their own person rule: their frequency cap and "maxPerMonth" count this service. Set "by" to "no_limit" and a "maxPerMonth" at least as high as the replacement limit (for example frequency "no_limit", maxPerMonth 5) so the replacement limit is the limit that applies.');
  lines.push('7. "by" is available: no confirmed blockout, no actual conflicting commitment in another service, and if their frequency is "every_other_week" this service is on their rotation.');
  lines.push('8. Adding "by" does not break a hard rule: never_together, cannotShareSundayWith, or being assigned two positions in one service.');
  lines.push('9. "never" frequency on "by" stops the rule, even if the replacement is listed.');
  lines.push('How it interacts with other rules and priority: the replacement is placed as a fixed choice before normal scoring, so "priority" (the scoring bonus for open slots) does not skip or force a replacement. A replacement that would break a hard pair rule or the one-position-per-service rule is rejected; the position rule check (never_same_sunday) also rejects or flags a service where both positions end up filled. Person caps, blockouts and "never" apply to both people. The checker reports a replacement rule when "by" is used more than "maxPerMonth" (attention), when "by" is scheduled 0 times and had an available service (attention suggestion naming a date), or when "by" had no available service that month (note). Several replacement rules are applied in array order and each keeps its own monthly count.');
  lines.push('');
  lines.push('Worked example files (each is one complete, valid rules file; replace the example people and positions with exact names from the lists in this prompt):');
  for (const ex of exampleRulesFiles()) {
    lines.push('');
    lines.push(`Example: ${ex.name}`);
    lines.push('```json');
    lines.push(JSON.stringify(ex.rules, null, 2));
    lines.push('```');
  }
  lines.push('');
  lines.push('Exact JSON shape to return:');
  lines.push('Return ONE JSON object with exactly these 12 top-level keys and no others: schemaVersion, folderId, folderName, positions, requiredPositions, slotsPerPosition, defaults, people, pairs, positionRules, replacements, preferences. Use [] for empty arrays and {} for empty objects. Do not add extra fields (for example no "type", "id" or "version" keys). Return valid JSON only in the object, with double quotes and no comments or trailing commas, so it passes the app\'s import check.');
  lines.push('');
  lines.push('Rules:');
  lines.push('- Use exact person names from the people lists in this prompt.');
  lines.push('- Use exact position names from the positions list for this folder.');
  lines.push('- Do not add fields that are not listed above.');
  lines.push('- Each person appears once in "people".');
  return lines.join('\n');
}
