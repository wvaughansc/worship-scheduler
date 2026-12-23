// Engine, validator and rules tests. Run with: npm test  (node --test tests/)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProposal,
  hydrateContext,
  checkSchedule,
  scheduleToText,
} from '../engine/engine.js';
import {
  greerRules,
  greerRulesForFolder,
  emptyRules,
  validateRules,
  diffRules,
} from '../engine/rules.js';
import { buildAiPrompt } from '../engine/ai-prompt.js';
import { describeRulesFormat } from '../engine/rules-format.js';
import { diffDays, addDays, monthLabel, defaultPlanMonth } from '../engine/dates.js';

const GREER_ROSTER_MAP = {
  'Bass Guitar': ['Tony White', 'Scott Lundin', 'Garrett DuBose', 'Camden Cunningham'],
  Drums: ['Chris Davis', 'Brandon Barrieau', 'Tyler King', 'Keegan Davis'],
  'Electric Guitar': ['Garrett DuBose', 'Tyler Poythress'],
  Keys: ['Laura Lynn King', 'Adam Satterfield', 'Francies Snoap', 'Rachel Asire', 'Max Borden'],
  Strings: ['Brittany Saunders'],
  Vocals: ['Catherine Peaden', 'Hannah Williams', 'Heather Nichols', 'Jenn Davis', 'Lindsey Sunde', 'Shelby Rice'],
  'Worship Leader': ['Will Vaughan', 'Max Borden'],
  Host: ['Todd Singletary'],
};

function greerRoster() {
  const byName = new Map();
  for (const [pos, names] of Object.entries(GREER_ROSTER_MAP)) {
    for (const name of names) {
      if (!byName.has(name)) byName.set(name, { name, personId: `p${byName.size + 1}`, positions: [] });
      byName.get(name).positions.push(pos);
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function plan(id, date, members = []) {
  return {
    id,
    date,
    title: '',
    times: [
      { startsAt: `${date}T14:00:00Z`, endsAt: `${date}T15:15:00Z`, timeType: 'service', name: '9am' },
      { startsAt: `${date}T16:00:00Z`, endsAt: `${date}T17:15:00Z`, timeType: 'service', name: '11am' },
    ],
    members,
  };
}

function greerInput(overrides = {}) {
  const folder = { id: 'greer-1', name: 'Greer 9am & 11am Service' };
  const roster = greerRoster();
  const rules = greerRulesForFolder(folder, Object.keys(GREER_ROSTER_MAP));
  return {
    month: '2026-01',
    folder,
    roster,
    rules,
    plans: [
      plan('prev', '2025-12-28'),
      plan('p1', '2026-01-04'),
      plan('p2', '2026-01-11'),
      plan('p3', '2026-01-18'),
      plan('p4', '2026-01-25'),
      plan('next', '2026-02-01'),
    ],
    peopleData: {},
    ...overrides,
  };
}

test('dates helpers', () => {
  assert.equal(monthLabel('2026-01'), 'January 2026');
  assert.equal(diffDays('2026-01-04', '2026-01-11'), 7);
  assert.equal(addDays('2026-01-31', 1), '2026-02-01');
  assert.equal(defaultPlanMonth(new Date('2026-12-20T15:00:00Z')), '2027-01');
});

test('Greer rules validate against the Greer roster and positions', () => {
  const folder = { id: 'greer-1', name: 'Greer 9am & 11am Service' };
  const rules = greerRulesForFolder(folder, Object.keys(GREER_ROSTER_MAP));
  const roster = greerRoster().map((r) => r.name);
  const v = validateRules(rules, {
    rosterNames: roster,
    allowedPositions: rules.positions,
    folderId: folder.id,
    folderName: folder.name,
  });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.rules.people['Tony White'].frequency, 'every_other_week');
  assert.equal(v.rules.people['Keegan Davis'].frequency, 'once_a_month');
  assert.equal(v.rules.people['Will Vaughan'].exemptRest, true);
  assert.equal(v.rules.people['Brittany Saunders'].maxPerMonth, 2);
  assert.equal(v.rules.pairs.length, 2);
  assert.equal(v.rules.positionRules[0].positions.join('|'), 'Electric Guitar|Strings');
  assert.equal(v.rules.replacements[0].by, 'Max Borden');
});

test('validator rejects unknown fields, people, values and wrong folder', () => {
  const folder = { id: 'f1', name: 'Greer Students' };
  const roster = ['Alex Smith', 'Sam Jones'];
  const opts = { rosterNames: roster, allowedPositions: ['Vocals', 'Keys'], folderId: 'f1', folderName: 'Greer Students' };

  let v = validateRules({ schemaVersion: 1, positions: ['Vocals'], bogus: true }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /Unknown top-level field: "bogus"/);

  v = validateRules({ schemaVersion: 1, positions: ['Vocals'], people: { 'Nobody Here': { frequency: 'never' } } }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /Unknown person: "Nobody Here"/);

  v = validateRules({ schemaVersion: 1, positions: ['Vocals'], people: { 'Alex Smith': { frequency: 'sometimes' } } }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /frequency/);

  v = validateRules({ schemaVersion: 1, positions: ['Vocals'], people: { 'Alex Smith': { rule: 'free text' } } }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /Unknown field "rule"/);

  v = validateRules({ schemaVersion: 1, folderId: 'other', positions: ['Vocals'] }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /folder id/);

  v = validateRules({ schemaVersion: 1, positions: ['Vocals'], pairs: [{ people: ['Alex Smith', 'Alex Smith'], rule: 'never_together' }] }, opts);
  assert.equal(v.ok, false);

  v = validateRules('not json', opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /not valid JSON/);
});

test('brand-new folder accepts an empty rules file and fills defaults', () => {
  const folder = { id: 'students-1', name: 'Greer Students' };
  const empty = emptyRules(folder, { positions: ['Vocals', 'Keys', 'Drums'] });
  const v = validateRules(empty, {
    rosterNames: ['Alex Smith'],
    allowedPositions: ['Vocals', 'Keys', 'Drums'],
    folderId: folder.id,
    folderName: folder.name,
  });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.deepEqual(v.rules.requiredPositions, ['Vocals', 'Keys', 'Drums']);
  assert.equal(v.rules.defaults.frequency, 'once_a_month');
  assert.equal(v.rules.defaults.noBackToBack, true);
  assert.deepEqual(v.rules.people, {});

  const minimal = validateRules({ schemaVersion: 1, positions: ['Vocals'] }, { rosterNames: [], allowedPositions: ['Vocals'], folderId: 'x' });
  assert.equal(minimal.ok, true);
});

test('diffRules describes person, pair and default changes', () => {
  const folder = { id: 'greer-1', name: 'Greer' };
  const oldRules = greerRules(folder);
  const newRules = JSON.parse(JSON.stringify(oldRules));
  newRules.people['Tony White'].frequency = 'every_week';
  newRules.defaults.frequency = 'no_limit';
  newRules.pairs.push({ people: ['Will Vaughan', 'Todd Singletary'], rule: 'last_resort' });
  delete newRules.people['Keegan Davis'];
  const changes = diffRules(oldRules, newRules);
  assert.ok(changes.some((c) => /Tony White: how often changed from Every other week to Every week/.test(c)), changes.join('\n'));
  assert.ok(changes.some((c) => /Default rule/.test(c)));
  assert.ok(changes.some((c) => /Added pair rule: Will Vaughan and Todd Singletary/.test(c)));
  assert.ok(changes.some((c) => /Removed personal rule for Keegan Davis/.test(c)));
});

test('Greer proposal: fills all required positions, no critical violations, rotation and rules hold', () => {
  const input = greerInput();
  const out = buildProposal(input);
  assert.equal(out.emptyReason, undefined);
  assert.equal(out.rows.length, 4);
  assert.equal(out.summary.critical, 0, JSON.stringify(out.violations.filter((v) => v.severity === 'critical'), null, 2));

  const positions = out.positions;
  for (const row of out.rows) {
    const slots = out.schedule[row.key];
    for (const req of out.requiredPositions) {
      assert.ok((slots[req] || []).length >= 1, `${row.date} missing ${req}`);
    }
    assert.equal((slots['Vocals'] || []).length, 2, `${row.date} needs 2 vocals`);
  }

  // Will leads most weeks; Max replaces him once as Worship Leader.
  const leaders = {};
  for (const row of out.rows) {
    const l = (out.schedule[row.key]['Worship Leader'] || [])[0];
    leaders[l] = (leaders[l] || 0) + 1;
  }
  assert.equal(leaders['Max Borden'], 1, JSON.stringify(leaders));
  assert.equal(leaders['Will Vaughan'], 3, JSON.stringify(leaders));

  // Todd hosts every week.
  for (const row of out.rows) {
    assert.deepEqual(out.schedule[row.key]['Host'], ['Todd Singletary']);
  }

  // Keegan Davis at most once.
  const keegan = out.rows.filter((r) => (out.schedule[r.key]['Drums'] || []).includes('Keegan Davis')).length;
  assert.ok(keegan <= 1, `Keegan served ${keegan} times`);

  // Tyler and Laura never together; electric and strings never together.
  for (const row of out.rows) {
    const day = new Set(positions.flatMap((p) => out.schedule[row.key][p] || []));
    assert.ok(!(day.has('Tyler King') && day.has('Laura Lynn King')), `${row.date}: Kings together`);
    assert.ok(!((out.schedule[row.key]['Electric Guitar'] || []).length && (out.schedule[row.key]['Strings'] || []).length), `${row.date}: electric + strings`);
  }

  // Tony White alternates: either 2 services (indices 0,2 or 1,3).
  const tonyRows = out.rows.filter((r) => (out.schedule[r.key]['Bass Guitar'] || []).includes('Tony White')).map((r) => r.index);
  assert.ok(tonyRows.length === 2 && tonyRows[1] - tonyRows[0] === 2, `Tony rows: ${tonyRows}`);

  // Nobody is double-booked in one service.
  for (const row of out.rows) {
    const names = positions.flatMap((p) => out.schedule[row.key][p] || []);
    assert.equal(new Set(names).size, names.length, `${row.date}: duplicate person`);
  }

  // Rules snapshot and version travel with the output.
  assert.equal(out.rules.people['Tony White'].frequency, 'every_other_week');
  assert.match(scheduleToText(out, out.schedule), /Worship Leader/);
});

test('every-other-week rotation respects the previous month boundary', () => {
  // If Tony played the last service of the previous month, he rests on the first row.
  const base = greerInput();
  base.plans = base.plans.map((p) =>
    p.id === 'prev'
      ? { ...p, members: [{ name: 'Tony White', personId: 'p1', position: 'Bass Guitar', status: 'confirmed' }] }
      : p
  );
  const out = buildProposal(base);
  const tonyRows = out.rows.filter((r) => (out.schedule[r.key]['Bass Guitar'] || []).includes('Tony White')).map((r) => r.index);
  assert.deepEqual(tonyRows, [1, 3]);
});

test('existing Planning Center entries are kept and missing plans are reported', () => {
  const base = greerInput();
  base.plans = base.plans.map((p) =>
    p.id === 'p1'
      ? { ...p, members: [{ name: 'Catherine Peaden', personId: 'p1', position: 'Vocals', status: 'confirmed' }] }
      : p
  );
  const out = buildProposal(base);
  assert.ok(out.schedule.p1.Vocals.includes('Catherine Peaden'));

  const empty = buildProposal({ ...greerInput(), plans: [plan('prev', '2025-12-28')] });
  assert.equal(empty.emptyReason, 'no_plans');
  assert.equal(empty.rows.length, 0);
  assert.match(empty.recommendation.points.join(' '), /no plans/i);
  assert.match(empty.recommendation.points.join(' '), /Create the plans in Planning Center first/i);
});

test('confirmed blockout is avoided when possible and flagged when forced', () => {
  const base = greerInput();
  base.plans = base.plans.map((p) =>
    p.id === 'p2' ? { ...p, members: [{ name: 'Todd Singletary', personId: 'p2', position: 'Host', status: 'confirmed' }] } : p
  );
  base.peopleData = {
    'Todd Singletary': {
      blockouts: [{ starts_at: '2026-01-11T00:00:00Z', ends_at: '2026-01-12T00:00:00Z', reason: 'Out of town' }],
      commitments: [],
    },
  };
  const out = buildProposal(base);
  // Todd is the only Host, so the existing entry stays and is flagged.
  assert.ok(out.violations.some((v) => v.category === 'Confirmed blockout' && v.person === 'Todd Singletary'));
});

test('live re-check catches a manual hard pair violation and last-resort pair', () => {
  const out = buildProposal(greerInput());
  const ctx = hydrateContext(out, out.rules);
  const edited = JSON.parse(JSON.stringify(out.schedule));
  // Put both Kings on the first service: Tyler on Drums and Laura Lynn on Keys.
  edited.p1['Drums'] = ['Tyler King'];
  edited.p1['Keys'] = ['Laura Lynn King'];
  const checked = checkSchedule(edited, ctx);
  assert.ok(checked.violations.some((v) => v.severity === 'critical' && v.category === 'Pair restriction'));

  // Chris and Jenn together is allowed but flagged as last resort.
  const ctx2 = hydrateContext(out, out.rules);
  void ctx2;
  const edited2 = JSON.parse(JSON.stringify(out.schedule));
  edited2.p1['Drums'] = ['Chris Davis'];
  edited2.p1['Vocals'] = ['Jenn Davis', edited2.p1['Vocals'].find((n) => n !== 'Jenn Davis') || 'Hannah Williams'];
  const checked2 = checkSchedule(edited2, hydrateContext(out, out.rules));
  assert.ok(checked2.violations.some((v) => v.category === 'Pair restriction (last resort)'));
});

test('another folder (Students) uses its own rules, positions and midweek plans', () => {
  const folder = { id: 'students-1', name: 'Greer Students' };
  const roster = [
    { name: 'Alex Smith', personId: 's1', positions: ['Worship Leader', 'Vocals'] },
    { name: 'Sam Jones', personId: 's2', positions: ['Keys'] },
    { name: 'Riley Cole', personId: 's3', positions: ['Drums'] },
    { name: 'Jordan Lee', personId: 's4', positions: ['Vocals'] },
  ];
  const rules = emptyRules(folder, { positions: ['Worship Leader', 'Vocals', 'Keys', 'Drums'] });
  rules.people['Alex Smith'] = { frequency: 'every_week', priority: true };
  rules.people['Sam Jones'] = { frequency: 'never' };
  const plans = [
    { id: 'w1', date: '2026-02-04', title: 'Midweek', times: [{ startsAt: '2026-02-04T23:00:00Z', endsAt: '2026-02-05T00:15:00Z' }], members: [] },
    { id: 'w2', date: '2026-02-08', title: 'Sunday', times: [{ startsAt: '2026-02-08T23:00:00Z', endsAt: '2026-02-09T00:15:00Z' }], members: [] },
  ];
  const out = buildProposal({ month: '2026-02', folder, roster, rules, plans, peopleData: {} });
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].date, '2026-02-04');
  assert.equal(out.rows[1].date, '2026-02-08');
  // Sam Jones is "never".
  for (const row of out.rows) assert.ok(!(out.schedule[row.key].Keys || []).includes('Sam Jones'));
  // No Sunday/Sunday pair rule carried over from Greer.
  assert.equal(out.rules.pairs.length, 0);
  // Two services 4 days apart: Alex (every week) is fine; others (default once a month) cannot serve both.
  const rileyRows = out.rows.filter((r) => (out.schedule[r.key].Drums || []).includes('Riley Cole'));
  assert.ok(rileyRows.length <= 1, 'once-a-month default caps Riley at one service');
});

test('AI prompt contains the format, folder, people and current rules', () => {
  const folder = { id: 'greer-1', name: 'Greer 9am & 11am Service' };
  const rules = greerRules(folder);
  const prompt = buildAiPrompt({
    folder,
    rules,
    roster: greerRoster(),
    pcoPeople: [{ full_name: 'Extra Person' }],
    positions: rules.positions,
  });
  assert.match(prompt, /Greer 9am & 11am Service/);
  assert.match(prompt, /Tony White/);
  assert.match(prompt, /Extra Person/);
  assert.match(prompt, /"frequency": "every_other_week"/);
  assert.ok(prompt.includes(describeRulesFormat()));
  assert.match(describeRulesFormat(), /"once_a_month"/);
  assert.match(describeRulesFormat(), /"never_together"/);
  assert.match(describeRulesFormat(), /schemaVersion/);
});
