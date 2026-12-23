// Rules file helpers: defaults for a new folder, the Greer rule set carried over
// from notion-sync, strict validation (used by the import box and the save
// button), and a human-readable diff (used by import preview and history).

import {
  SCHEMA_VERSION,
  FREQUENCIES,
  PAIR_RULES,
  POSITION_RULES,
  REPLACEMENT_WHEN,
  PREFERENCE_CHOICES,
  DEFAULT_FREQUENCY,
  TOP_LEVEL_FIELDS,
  PERSON_FIELDS,
  frequencyLabel,
  pairRuleLabel,
  preferenceLabel,
} from './rules-format.js';

const FREQ_VALUES = new Set(FREQUENCIES.map((f) => f.value));
const PAIR_VALUES = new Set(PAIR_RULES.map((f) => f.value));
const POSRULE_VALUES = new Set(POSITION_RULES.map((f) => f.value));
const WHEN_VALUES = new Set(REPLACEMENT_WHEN.map((f) => f.value));
const PREF_VALUES = new Set(PREFERENCE_CHOICES.map((f) => f.value));

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function uniq(list) {
  const out = [];
  for (const x of list) if (!out.includes(x)) out.push(x);
  return out;
}

export function normalizeName(name) {
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
}

// Case-insensitive lookup of a name in a list. Returns the canonical list entry.
export function matchName(name, names) {
  const n = normalizeName(name).toLowerCase();
  if (!n) return null;
  for (const candidate of names || []) {
    if (normalizeName(candidate).toLowerCase() === n) return normalizeName(candidate);
  }
  return null;
}

export function emptyRules(folder = {}, options = {}) {
  const positions = uniq((options.positions || []).map(normalizeName).filter(Boolean));
  const required = (options.requiredPositions || positions).filter((p) => positions.includes(p));
  return {
    schemaVersion: SCHEMA_VERSION,
    folderId: String(folder.id || options.folderId || ''),
    folderName: String(folder.name || options.folderName || ''),
    positions,
    requiredPositions: required,
    slotsPerPosition: options.slotsPerPosition || {},
    defaults: { frequency: DEFAULT_FREQUENCY, noBackToBack: true },
    people: {},
    pairs: [],
    positionRules: [],
    replacements: [],
    preferences: [],
  };
}

// Folder names that look like the Greer adult worship service (not students, forge, kids, youth).
export function isGreerAdultFolder(name) {
  const n = String(name || '');
  if (/student|forge|youth|kids|children|middle|high\s*school/i.test(n)) return false;
  return /greer/i.test(n) && /(9\s*&\s*11|9\s*am|adult|sunday|worship)/i.test(n);
}

// Greer Adult Worship rules carried over from desk_widget/scheduler-rules.js.
export function greerRules(folder = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    folderId: String(folder.id || ''),
    folderName: String(folder.name || 'Greer 9am & 11am Service'),
    positions: [
      'Bass Guitar',
      'Drums',
      'Electric Guitar',
      'Keys',
      'Strings',
      'Vocals',
      'Worship Leader',
      'Host',
    ],
    requiredPositions: ['Worship Leader', 'Host', 'Vocals', 'Drums', 'Bass Guitar', 'Keys'],
    slotsPerPosition: { Vocals: 2 },
    defaults: { frequency: 'once_a_month', noBackToBack: true },
    people: {
      'Will Vaughan': {
        frequency: 'every_week',
        priority: true,
        exemptRest: true,
        defaultPosition: 'Worship Leader',
        note: 'Default worship leader.',
      },
      'Todd Singletary': {
        frequency: 'every_week',
        priority: true,
        exemptRest: true,
        note: 'Host.',
      },
      'Tony White': {
        frequency: 'every_other_week',
        note: 'Every-other-week bass rotation.',
      },
      'Keegan Davis': {
        frequency: 'once_a_month',
        note: 'Drums, at most once a month.',
      },
      'Chris Davis': {
        frequency: 'no_limit',
        note: 'Drums. Never with Jenn Davis except last resort.',
      },
      'Jenn Davis': {
        frequency: 'twice_a_month',
        note: 'Vocals. Up to twice a month. Never with Chris Davis except last resort.',
      },
      'Catherine Peaden': { frequency: 'twice_a_month', note: 'Vocals. Up to twice a month.' },
      'Hannah Williams': { frequency: 'twice_a_month', note: 'Vocals. Up to twice a month.' },
      'Heather Nichols': { frequency: 'twice_a_month', note: 'Vocals. Up to twice a month.' },
      'Lindsey Sunde': { frequency: 'twice_a_month', note: 'Vocals. Up to twice a month.' },
      'Shelby Rice': { frequency: 'twice_a_month', note: 'Vocals. Up to twice a month.' },
      'Tyler King': {
        frequency: 'no_limit',
        note: 'Drums. Never in the same service as Laura Lynn King.',
      },
      'Laura Lynn King': {
        frequency: 'no_limit',
        note: 'Keys. Never in the same service as Tyler King.',
      },
      'Brittany Saunders': {
        frequency: 'once_a_month',
        maxPerMonth: 2,
        note: 'Strings. Twice a month is the maximum; once is preferable.',
      },
      'Max Borden': {
        frequency: 'no_limit',
        maxPerMonth: 5,
        note: 'Leads in place of Will Vaughan up to 5 services a month when available; otherwise plays keys.',
      },
      'Scott Lundin': {
        ignoreOtherAssignments: ['Cabin'],
        note: 'Bass guitar preferred. Ignore his Cabin assignment when checking conflicts and workload.',
      },
    },
    pairs: [
      {
        people: ['Tyler King', 'Laura Lynn King'],
        rule: 'never_together',
        note: 'They must never serve in the same service.',
      },
      {
        people: ['Chris Davis', 'Jenn Davis'],
        rule: 'last_resort',
        note: 'Never together except as a last resort.',
      },
    ],
    positionRules: [
      {
        rule: 'never_same_sunday',
        positions: ['Electric Guitar', 'Strings'],
        note: 'Electric guitar and strings never on the same Sunday.',
      },
    ],
    replacements: [
      {
        for: 'Will Vaughan',
        by: 'Max Borden',
        position: 'Worship Leader',
        when: 'when_available',
        maxPerMonth: 5,
        note: 'Max Borden replaces Will Vaughan as Worship Leader when available, up to 5 services a month.',
      },
    ],
    preferences: [
      { person: 'Garrett DuBose', position: 'Bass Guitar', preference: 'avoid', note: 'Garrett is primarily an electric guitar player.' },
      { person: 'Scott Lundin', position: 'Drums', preference: 'avoid', note: 'Bass guitar is preferred; drums only when needed.' },
      { person: 'Scott Lundin', position: 'Bass Guitar', preference: 'prefer', note: '' },
    ],
  };
}

// Greer rules merged with the positions Planning Center actually has for the folder.
export function greerRulesForFolder(folder, pcoPositions = []) {
  const base = greerRules(folder);
  const pco = uniq((pcoPositions || []).map(normalizeName).filter(Boolean));
  const positions = uniq([...base.positions, ...pco]);
  base.positions = positions;
  base.requiredPositions = base.requiredPositions.filter((p) => positions.includes(p));
  return base;
}

// Upgrade a stored rules file to the current schema version.
// schemaVersion 1 -> 2: only additive changes (new optional person fields and the
// new "twice_a_month" frequency), so the file stays valid and is migrated cleanly.
// For the Greer adult folder, the new Greer seed values are applied only where the
// stored value still matches the old v1 seed. Imported files are not migrated:
// the validator rejects any file whose schemaVersion is not current.
export function migrateRules(input, folder = {}, options = {}) {
  if (!isObj(input)) return input;
  if (input.schemaVersion === SCHEMA_VERSION) return input;
  if (input.schemaVersion !== 1 || SCHEMA_VERSION !== 2) return input;
  const out = JSON.parse(JSON.stringify(input));
  out.schemaVersion = SCHEMA_VERSION;
  if (isGreerAdultFolder(folder && folder.name)) upgradeGreerRulesV1(out);
  void options;
  return out;
}

function upgradeGreerRulesV1(rules) {
  const people = isObj(rules.people) ? rules.people : {};
  // Vocals: old seed was no_limit with the "more than two" note.
  const vocals = ['Jenn Davis', 'Catherine Peaden', 'Hannah Williams', 'Heather Nichols', 'Lindsey Sunde', 'Shelby Rice'];
  for (const name of vocals) {
    const rule = people[name];
    if (!rule || rule.frequency !== 'no_limit') continue;
    // Only upgrade the old v1 seed notes; a note the user changed is kept.
    const oldNote = String(rule.note || '');
    const isOldSeed = !oldNote
      || oldNote === 'Vocals. More than two services a month should be avoided.'
      || oldNote === 'Vocals. Never with Chris Davis except last resort.';
    if (!isOldSeed) continue;
    rule.frequency = 'twice_a_month';
    rule.note = name === 'Jenn Davis'
      ? 'Vocals. Up to twice a month. Never with Chris Davis except last resort.'
      : 'Vocals. Up to twice a month.';
  }
  // Will Vaughan: default position Worship Leader.
  const will = people['Will Vaughan'];
  if (will && will.frequency === 'every_week' && !will.defaultPosition) will.defaultPosition = 'Worship Leader';
  // Max Borden: replacement up to 5 services a month, so his own cap must allow it.
  const max = people['Max Borden'];
  if (max && max.frequency === 'once_a_month' && max.maxPerMonth == null) {
    max.frequency = 'no_limit';
    max.maxPerMonth = 5;
    max.note = 'Leads in place of Will Vaughan up to 5 services a month when available; otherwise plays keys.';
  }
  // Scott Lundin: ignore his Cabin assignment.
  const scott = people['Scott Lundin'];
  if (!scott) {
    people['Scott Lundin'] = {
      ignoreOtherAssignments: ['Cabin'],
      note: 'Bass guitar preferred. Ignore his Cabin assignment when checking conflicts and workload.',
    };
  } else if (!Array.isArray(scott.ignoreOtherAssignments) || !scott.ignoreOtherAssignments.length) {
    scott.ignoreOtherAssignments = ['Cabin'];
  }
  rules.people = people;
  // Replacement for Will by Max: old seed limit was 1.
  for (const rep of rules.replacements || []) {
    if (rep.for === 'Will Vaughan' && rep.by === 'Max Borden' && rep.position === 'Worship Leader' && (rep.maxPerMonth == null || rep.maxPerMonth === 1)) {
      rep.maxPerMonth = 5;
      rep.note = 'Max Borden replaces Will Vaughan as Worship Leader when available, up to 5 services a month.';
    }
  }
}

// Validate and normalize a rules file. Strict: anything not in the schema is an
// error, because an imported file must never silently apply unknown rules.
// options: { rosterNames, extraNames, allowedPositions, folderId, folderName }
export function validateRules(input, options = {}) {
  const errors = [];
  const warnings = [];
  const rosterNames = (options.rosterNames || []).map(normalizeName).filter(Boolean);
  const extraNames = (options.extraNames || []).map(normalizeName).filter(Boolean);
  const knownNames = uniq([...rosterNames, ...extraNames]);
  const allowedPositions = uniq((options.allowedPositions || []).map(normalizeName).filter(Boolean));
  const folderId = options.folderId != null ? String(options.folderId) : null;

  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (e) {
      return { ok: false, errors: [`The file is not valid JSON: ${e.message}`], warnings, rules: null };
    }
  }
  if (!isObj(raw)) {
    return { ok: false, errors: ['The rules file must be a JSON object.'], warnings, rules: null };
  }

  const err = (msg) => errors.push(msg);

  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_FIELDS.includes(key)) err(`Unknown top-level field: "${key}".`);
  }

  if (raw.schemaVersion !== SCHEMA_VERSION) {
    err(`"schemaVersion" must be ${SCHEMA_VERSION}.`);
  }
  if (raw.folderId != null && raw.folderId !== '' && typeof raw.folderId !== 'string' && typeof raw.folderId !== 'number') {
    err('"folderId" must be text.');
  }
  if (folderId && raw.folderId != null && raw.folderId !== '' && String(raw.folderId) !== folderId) {
    err(`This rules file is for folder id "${raw.folderId}", not for this folder ("${folderId}").`);
  }
  if (raw.folderName != null && typeof raw.folderName !== 'string') err('"folderName" must be text.');

  // Positions
  let positions = [];
  if (raw.positions != null) {
    if (!Array.isArray(raw.positions)) err('"positions" must be an array of position names.');
    else {
      for (const p of raw.positions) {
        const name = typeof p === 'string' ? normalizeName(p) : '';
        if (!name) { err('"positions" must contain only non-empty text.'); continue; }
        const canon = matchName(name, allowedPositions);
        if (allowedPositions.length && !canon) {
          err(`Unknown position in "positions": "${name}". Use one of: ${allowedPositions.join(', ')}.`);
          positions.push(name);
        } else positions.push(canon || name);
      }
      positions = uniq(positions);
    }
  } else {
    positions = allowedPositions.slice();
  }
  const positionKnown = (name) => positions.includes(matchName(name, positions) || name);
  const canonPosition = (name) => matchName(name, [...positions, ...allowedPositions]) || normalizeName(name);

  // Required positions
  let requiredPositions = [];
  if (raw.requiredPositions != null) {
    if (!Array.isArray(raw.requiredPositions)) err('"requiredPositions" must be an array of position names.');
    else {
      for (const p of raw.requiredPositions) {
        const name = typeof p === 'string' ? canonPosition(p) : '';
        if (!name || !positionKnown(name)) { err(`Unknown position in "requiredPositions": "${p}".`); continue; }
        requiredPositions.push(name);
      }
      requiredPositions = uniq(requiredPositions);
    }
  } else {
    requiredPositions = positions.slice();
  }

  // Slots per position
  const slotsPerPosition = {};
  if (raw.slotsPerPosition != null) {
    if (!isObj(raw.slotsPerPosition)) err('"slotsPerPosition" must be an object like {"Vocals": 2}.');
    else {
      for (const [k, v] of Object.entries(raw.slotsPerPosition)) {
        const pos = canonPosition(k);
        if (!positionKnown(pos)) { err(`Unknown position in "slotsPerPosition": "${k}".`); continue; }
        if (!Number.isInteger(v) || v < 1 || v > 5) { err(`"slotsPerPosition.${k}" must be a whole number from 1 to 5.`); continue; }
        if (v > 1) slotsPerPosition[pos] = v;
      }
    }
  }

  // Defaults
  const defaults = { frequency: DEFAULT_FREQUENCY, noBackToBack: true };
  if (raw.defaults != null) {
    if (!isObj(raw.defaults)) err('"defaults" must be an object.');
    else {
      for (const key of Object.keys(raw.defaults)) {
        if (key !== 'frequency' && key !== 'noBackToBack') err(`Unknown field in "defaults": "${key}".`);
      }
      if (raw.defaults.frequency != null) {
        if (!FREQ_VALUES.has(raw.defaults.frequency)) err(`"defaults.frequency" must be one of: ${[...FREQ_VALUES].join(', ')}.`);
        else defaults.frequency = raw.defaults.frequency;
      }
      if (raw.defaults.noBackToBack != null) {
        if (typeof raw.defaults.noBackToBack !== 'boolean') err('"defaults.noBackToBack" must be true or false.');
        else defaults.noBackToBack = raw.defaults.noBackToBack;
      }
    }
  }

  // People
  const people = {};
  if (raw.people != null) {
    if (!isObj(raw.people)) err('"people" must be an object keyed by person name.');
    else {
      for (const [rawName, value] of Object.entries(raw.people)) {
        const name = matchName(rawName, knownNames);
        if (!name) {
          err(`Unknown person: "${rawName}". They are not on this folder's team and not in Planning Center. Add them to the team in Planning Center first.`);
          continue;
        }
        if (people[name]) { err(`Person appears more than once: "${name}".`); continue; }
        if (!isObj(value)) { err(`Rule for "${name}" must be an object.`); continue; }
        for (const key of Object.keys(value)) {
          if (!PERSON_FIELDS.includes(key)) err(`Unknown field "${key}" in the rule for "${name}".`);
        }
        const out = {};
        if (value.frequency != null) {
          if (!FREQ_VALUES.has(value.frequency)) err(`"frequency" for "${name}" must be one of: ${[...FREQ_VALUES].join(', ')}.`);
          else out.frequency = value.frequency;
        }
        if (value.maxPerMonth != null) {
          if (!Number.isInteger(value.maxPerMonth) || value.maxPerMonth < 1 || value.maxPerMonth > 10) {
            err(`"maxPerMonth" for "${name}" must be a whole number from 1 to 10, or null.`);
          } else out.maxPerMonth = value.maxPerMonth;
        }
        for (const flag of ['priority', 'exemptRest', 'onTeam']) {
          if (value[flag] != null) {
            if (typeof value[flag] !== 'boolean') err(`"${flag}" for "${name}" must be true or false.`);
            else out[flag] = value[flag];
          }
        }
        if (value.cannotShareSundayWith != null) {
          if (!Array.isArray(value.cannotShareSundayWith)) err(`"cannotShareSundayWith" for "${name}" must be an array of names.`);
          else {
            const list = [];
            for (const otherRaw of value.cannotShareSundayWith) {
              const other = matchName(otherRaw, knownNames);
              if (!other) err(`Unknown person "${otherRaw}" in "cannotShareSundayWith" for "${name}".`);
              else if (other === name) err(`"${name}" cannot share a Sunday with themselves.`);
              else if (!list.includes(other)) list.push(other);
            }
            if (list.length) out.cannotShareSundayWith = list;
          }
        }
        if (value.defaultPosition != null) {
          if (typeof value.defaultPosition !== 'string') err(`"defaultPosition" for "${name}" must be a position name.`);
          else {
            const pos = canonPosition(value.defaultPosition);
            if (!pos || !positionKnown(pos)) err(`Unknown position "${value.defaultPosition}" in "defaultPosition" for "${name}".`);
            else out.defaultPosition = pos;
          }
        }
        if (value.ignoreOtherAssignments != null) {
          if (!Array.isArray(value.ignoreOtherAssignments)) err(`"ignoreOtherAssignments" for "${name}" must be an array of text matches.`);
          else {
            const list = [];
            for (const rawText of value.ignoreOtherAssignments) {
              if (typeof rawText !== 'string' || !rawText.trim()) {
                err(`"ignoreOtherAssignments" for "${name}" must contain only non-empty text.`);
                continue;
              }
              const text = rawText.trim().slice(0, 100);
              if (!list.some((x) => x.toLowerCase() === text.toLowerCase())) list.push(text);
            }
            if (list.length) out.ignoreOtherAssignments = list;
          }
        }
        if (value.positions != null) {
          if (!Array.isArray(value.positions)) err(`"positions" for "${name}" must be an array of position names or null.`);
          else {
            const list = [];
            for (const p of value.positions) {
              const pos = typeof p === 'string' ? canonPosition(p) : '';
              if (!pos || !positionKnown(pos)) err(`Unknown position "${p}" in positions for "${name}".`);
              else if (!list.includes(pos)) list.push(pos);
            }
            out.positions = list;
          }
        }
        if (value.note != null) {
          if (typeof value.note !== 'string') err(`"note" for "${name}" must be text.`);
          else out.note = value.note.slice(0, 1000);
        }
        people[name] = out;
      }
    }
  }

  // Pairs
  const pairs = [];
  if (raw.pairs != null) {
    if (!Array.isArray(raw.pairs)) err('"pairs" must be an array.');
    else {
      raw.pairs.forEach((item, i) => {
        const where = `pairs[${i}]`;
        if (!isObj(item)) { err(`${where} must be an object.`); return; }
        for (const key of Object.keys(item)) {
          if (!['people', 'rule', 'note'].includes(key)) err(`Unknown field "${key}" in ${where}.`);
        }
        if (!Array.isArray(item.people) || item.people.length !== 2) { err(`${where}.people must be an array of two person names.`); return; }
        const a = matchName(item.people[0], knownNames);
        const b = matchName(item.people[1], knownNames);
        if (!a) err(`Unknown person "${item.people[0]}" in ${where}.`);
        if (!b) err(`Unknown person "${item.people[1]}" in ${where}.`);
        if (!a || !b) return;
        if (a === b) { err(`${where} must list two different people.`); return; }
        if (!PAIR_VALUES.has(item.rule)) { err(`${where}.rule must be one of: ${[...PAIR_VALUES].join(', ')}.`); return; }
        const out = { people: [a, b], rule: item.rule };
        if (item.note != null) {
          if (typeof item.note !== 'string') err(`${where}.note must be text.`);
          else out.note = item.note.slice(0, 1000);
        }
        pairs.push(out);
      });
    }
  }

  // Position rules
  const positionRules = [];
  if (raw.positionRules != null) {
    if (!Array.isArray(raw.positionRules)) err('"positionRules" must be an array.');
    else {
      raw.positionRules.forEach((item, i) => {
        const where = `positionRules[${i}]`;
        if (!isObj(item)) { err(`${where} must be an object.`); return; }
        for (const key of Object.keys(item)) {
          if (!['rule', 'positions', 'note'].includes(key)) err(`Unknown field "${key}" in ${where}.`);
        }
        if (!POSRULE_VALUES.has(item.rule)) { err(`${where}.rule must be one of: ${[...POSRULE_VALUES].join(', ')}.`); return; }
        if (!Array.isArray(item.positions) || item.positions.length !== 2) { err(`${where}.positions must list two positions.`); return; }
        const a = canonPosition(item.positions[0]);
        const b = canonPosition(item.positions[1]);
        if (!positionKnown(a)) { err(`Unknown position "${item.positions[0]}" in ${where}.`); return; }
        if (!positionKnown(b)) { err(`Unknown position "${item.positions[1]}" in ${where}.`); return; }
        if (a === b) { err(`${where} must list two different positions.`); return; }
        const out = { rule: item.rule, positions: [a, b] };
        if (item.note != null) {
          if (typeof item.note !== 'string') err(`${where}.note must be text.`);
          else out.note = item.note.slice(0, 1000);
        }
        positionRules.push(out);
      });
    }
  }

  // Replacements
  const replacements = [];
  if (raw.replacements != null) {
    if (!Array.isArray(raw.replacements)) err('"replacements" must be an array.');
    else {
      raw.replacements.forEach((item, i) => {
        const where = `replacements[${i}]`;
        if (!isObj(item)) { err(`${where} must be an object.`); return; }
        for (const key of Object.keys(item)) {
          if (!['for', 'by', 'position', 'when', 'maxPerMonth', 'note'].includes(key)) err(`Unknown field "${key}" in ${where}.`);
        }
        const forName = matchName(item.for, knownNames);
        const byName = matchName(item.by, knownNames);
        if (!forName) { err(`Unknown person "${item.for}" in ${where}.for.`); return; }
        if (!byName) { err(`Unknown person "${item.by}" in ${where}.by.`); return; }
        if (forName === byName) { err(`${where} must list two different people.`); return; }
        const pos = canonPosition(item.position);
        if (!positionKnown(pos)) { err(`Unknown position "${item.position}" in ${where}.`); return; }
        const when = item.when == null ? 'when_available' : item.when;
        if (!WHEN_VALUES.has(when)) { err(`${where}.when must be one of: ${[...WHEN_VALUES].join(', ')}.`); return; }
        const max = item.maxPerMonth == null ? 1 : item.maxPerMonth;
        if (!Number.isInteger(max) || max < 1 || max > 10) { err(`${where}.maxPerMonth must be a whole number from 1 to 10.`); return; }
        const out = { for: forName, by: byName, position: pos, when, maxPerMonth: max };
        if (item.note != null) {
          if (typeof item.note !== 'string') err(`${where}.note must be text.`);
          else out.note = item.note.slice(0, 1000);
        }
        replacements.push(out);
      });
    }
  }

  // Preferences
  const preferences = [];
  if (raw.preferences != null) {
    if (!Array.isArray(raw.preferences)) err('"preferences" must be an array.');
    else {
      raw.preferences.forEach((item, i) => {
        const where = `preferences[${i}]`;
        if (!isObj(item)) { err(`${where} must be an object.`); return; }
        for (const key of Object.keys(item)) {
          if (!['person', 'position', 'preference', 'note'].includes(key)) err(`Unknown field "${key}" in ${where}.`);
        }
        const person = matchName(item.person, knownNames);
        if (!person) { err(`Unknown person "${item.person}" in ${where}.person.`); return; }
        const pos = canonPosition(item.position);
        if (!positionKnown(pos)) { err(`Unknown position "${item.position}" in ${where}.`); return; }
        if (!PREF_VALUES.has(item.preference)) { err(`${where}.preference must be one of: ${[...PREF_VALUES].join(', ')}.`); return; }
        const out = { person, position: pos, preference: item.preference };
        if (item.note != null) {
          if (typeof item.note !== 'string') err(`${where}.note must be text.`);
          else out.note = item.note.slice(0, 1000);
        }
        preferences.push(out);
      });
    }
  }

  // Non-blocking warnings
  for (const [name, rule] of Object.entries(people)) {
    if (rule.frequency === 'once_a_month' && rule.maxPerMonth && rule.maxPerMonth > 1) {
      warnings.push(`${name}: frequency is "once a month" but maxPerMonth is ${rule.maxPerMonth}. The scheduler will use maxPerMonth.`);
    }
    if (rule.onTeam === false && !rosterNames.includes(name)) {
      warnings.push(`${name} is not on the team in Planning Center. Add them to the team so they show up automatically next time.`);
    }
  }
  for (const r of replacements) {
    if (people[r.by] && people[r.by].frequency === 'never') warnings.push(`Replacement ${r.by} is set to "never".`);
  }
  if (!positions.length) warnings.push('No positions are listed. Add the positions Planning Center uses for this folder.');

  if (errors.length) return { ok: false, errors, warnings, rules: null };

  return {
    ok: true,
    errors: [],
    warnings,
    rules: {
      schemaVersion: SCHEMA_VERSION,
      folderId: folderId || String(raw.folderId || ''),
      folderName: String(options.folderName || raw.folderName || ''),
      positions,
      requiredPositions,
      slotsPerPosition,
      defaults,
      people,
      pairs,
      positionRules,
      replacements,
      preferences,
    },
  };
}

function listDiff(label, a = [], b = []) {
  const out = [];
  for (const x of a) if (!b.includes(x)) out.push(x);
  for (const x of b) if (!a.includes(x)) out.push(x);
  return out;
}

function personSummary(rule, defaults) {
  const parts = [];
  const freq = rule.frequency || (defaults && defaults.frequency) || DEFAULT_FREQUENCY;
  parts.push(frequencyLabel(freq).toLowerCase());
  if (rule.maxPerMonth) parts.push(`max ${rule.maxPerMonth} per month`);
  if (rule.priority) parts.push('schedule first');
  if (rule.exemptRest) parts.push('exempt from rest rules');
  if (rule.cannotShareSundayWith && rule.cannotShareSundayWith.length) {
    parts.push(`never with ${rule.cannotShareSundayWith.join(', ')}`);
  }
  if (rule.defaultPosition) parts.push(`default position: ${rule.defaultPosition}`);
  if (rule.ignoreOtherAssignments && rule.ignoreOtherAssignments.length) {
    parts.push(`ignores other assignments: ${rule.ignoreOtherAssignments.join(', ')}`);
  }
  if (rule.positions && rule.positions.length) parts.push(`positions: ${rule.positions.join(', ')}`);
  return parts.join('; ');
}

// Human-readable list of what changed between two rules files.
export function diffRules(oldRules, newRules) {
  const changes = [];
  if (!oldRules || !newRules) return ['Initial rules file'];
  const o = oldRules;
  const n = newRules;

  if ((o.defaults && o.defaults.frequency) !== (n.defaults && n.defaults.frequency)) {
    changes.push(`Default rule: how often changed from ${frequencyLabel(o.defaults && o.defaults.frequency)} to ${frequencyLabel(n.defaults && n.defaults.frequency)}.`);
  }
  if (Boolean(o.defaults && o.defaults.noBackToBack) !== Boolean(n.defaults && n.defaults.noBackToBack)) {
    changes.push(`Default rule: no back-to-back ${n.defaults && n.defaults.noBackToBack ? 'turned on' : 'turned off'}.`);
  }
  const posDiff = listDiff('positions', o.positions || [], n.positions || []);
  if (posDiff.length) {
    const added = posDiff.filter((p) => (n.positions || []).includes(p));
    const removed = posDiff.filter((p) => (o.positions || []).includes(p));
    changes.push(`Positions:${added.length ? ` added ${added.join(', ')}` : ''}${removed.length ? `${added.length ? ';' : ''} removed ${removed.join(', ')}` : ''}.`);
  }
  const reqDiff = listDiff('required', o.requiredPositions || [], n.requiredPositions || []);
  if (reqDiff.length) {
    const added = reqDiff.filter((p) => (n.requiredPositions || []).includes(p));
    const removed = reqDiff.filter((p) => (o.requiredPositions || []).includes(p));
    changes.push(`Required positions:${added.length ? ` added ${added.join(', ')}` : ''}${removed.length ? `${added.length ? ';' : ''} removed ${removed.join(', ')}` : ''}.`);
  }
  const slotKeys = new Set([...Object.keys(o.slotsPerPosition || {}), ...Object.keys(n.slotsPerPosition || {})]);
  for (const pos of slotKeys) {
    const a = (o.slotsPerPosition || {})[pos] || 1;
    const b = (n.slotsPerPosition || {})[pos] || 1;
    if (a !== b) changes.push(`${pos}: slots changed from ${a} to ${b}.`);
  }

  const oPeople = o.people || {};
  const nPeople = n.people || {};
  const names = uniq([...Object.keys(oPeople), ...Object.keys(nPeople)]);
  for (const name of names) {
    const a = oPeople[name];
    const b = nPeople[name];
    if (!a && b) {
      changes.push(`Added ${name}: ${personSummary(b, n.defaults)}.`);
      continue;
    }
    if (a && !b) {
      changes.push(`Removed personal rule for ${name}; now uses the default rule.`);
      continue;
    }
    const fields = [
      ['frequency', 'how often', (v) => (v == null ? 'default' : frequencyLabel(v))],
      ['maxPerMonth', 'max per month', (v) => (v == null ? 'default' : String(v))],
      ['priority', 'schedule first', (v) => (v ? 'yes' : 'no')],
      ['exemptRest', 'exempt from rest rules', (v) => (v ? 'yes' : 'no')],
      ['defaultPosition', 'default position', (v) => v || 'none'],
      ['ignoreOtherAssignments', 'ignored other assignments', (v) => (v && v.length ? v.join(', ') : 'none')],
      ['positions', 'positions', (v) => (v && v.length ? v.join(', ') : 'team default')],
      ['note', 'note', (v) => (v ? 'changed' : 'cleared')],
    ];
    for (const [field, label, fmt] of fields) {
      const av = fmt(a[field]);
      const bv = fmt(b[field]);
      if (av !== bv) changes.push(`${name}: ${label} changed from ${av} to ${bv}.`);
    }
    const aShare = a.cannotShareSundayWith || [];
    const bShare = b.cannotShareSundayWith || [];
    const added = bShare.filter((x) => !aShare.includes(x));
    const removed = aShare.filter((x) => !bShare.includes(x));
    if (added.length) changes.push(`${name}: can no longer share a Sunday with ${added.join(', ')}.`);
    if (removed.length) changes.push(`${name}: may share a Sunday with ${removed.join(', ')} again.`);
  }

  const pairKey = (p) => [...p.people].sort().join('|');
  const oPairs = new Map((o.pairs || []).map((p) => [pairKey(p), p]));
  const nPairs = new Map((n.pairs || []).map((p) => [pairKey(p), p]));
  for (const [key, p] of nPairs) {
    const old = oPairs.get(key);
    if (!old) changes.push(`Added pair rule: ${p.people.join(' and ')} — ${pairRuleLabel(p.rule)}.`);
    else if (old.rule !== p.rule) changes.push(`Pair rule ${p.people.join(' and ')}: changed from ${pairRuleLabel(old.rule)} to ${pairRuleLabel(p.rule)}.`);
  }
  for (const [key, p] of oPairs) if (!nPairs.has(key)) changes.push(`Removed pair rule: ${p.people.join(' and ')} — ${pairRuleLabel(p.rule)}.`);

  const posRuleKey = (p) => [...p.positions].sort().join('|');
  const oPos = new Map((o.positionRules || []).map((p) => [posRuleKey(p), p]));
  const nPos = new Map((n.positionRules || []).map((p) => [posRuleKey(p), p]));
  for (const [key, p] of nPos) if (!oPos.has(key)) changes.push(`Added position rule: ${p.positions.join(' and ')} — ${positionRuleLabel(p.rule)}.`);
  for (const [key, p] of oPos) if (!nPos.has(key)) changes.push(`Removed position rule: ${p.positions.join(' and ')} — ${positionRuleLabel(p.rule)}.`);

  const repLabel = (r) => `${r.by} replaces ${r.for} as ${r.position} when available${r.maxPerMonth && r.maxPerMonth !== 1 ? `, up to ${r.maxPerMonth} services a month` : ', once a month'}`;
  const oRep = new Map((o.replacements || []).map((r) => [`${r.for}|${r.by}|${r.position}`, r]));
  const nRep = new Map((n.replacements || []).map((r) => [`${r.for}|${r.by}|${r.position}`, r]));
  for (const [key, r] of nRep) {
    const old = oRep.get(key);
    if (!old) changes.push(`Added replacement rule: ${repLabel(r)}.`);
    else if ((old.maxPerMonth || 1) !== (r.maxPerMonth || 1) || old.when !== r.when) changes.push(`Changed replacement rule: ${repLabel(r)}.`);
  }
  for (const [key, r] of oRep) if (!nRep.has(key)) changes.push(`Removed replacement rule: ${repLabel(r)}.`);

  const prefLabel = (p) => `${p.person} ${p.preference} ${p.position}`;
  const oPref = new Map((o.preferences || []).map((p) => [`${p.person}|${p.position}|${p.preference}`, p]));
  const nPref = new Map((n.preferences || []).map((p) => [`${p.person}|${p.position}|${p.preference}`, p]));
  for (const [key, p] of nPref) if (!oPref.has(key)) changes.push(`Added preference: ${prefLabel(p)}.`);
  for (const [key, p] of oPref) if (!nPref.has(key)) changes.push(`Removed preference: ${prefLabel(p)}.`);

  return changes.length ? changes : ['No rule changes.'];
}
