// Engine, validator and rules tests. Run with: npm test  (node --test tests/)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProposal,
  hydrateContext,
  checkSchedule,
  scheduleToText,
  matchesIgnoredAssignment,
} from '../engine/engine.js';
import {
  greerRules,
  greerRulesForFolder,
  emptyRules,
  validateRules,
  diffRules,
  migrateRules,
} from '../engine/rules.js';
import { buildAiPrompt } from '../engine/ai-prompt.js';
import { describeRulesFormat, SCHEMA_VERSION } from '../engine/rules-format.js';
import { diffDays, addDays, monthLabel, defaultPlanMonth } from '../engine/dates.js';
import { teamPeople, splitRulePeople, searchPeople, teamNote } from '../engine/rules-view.js';
import { folderCampus, buildCampusTree, campusSelectionState, toggleCampusSelection } from '../engine/campus.js';

const V = SCHEMA_VERSION;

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
  assert.equal(v.rules.people['Will Vaughan'].defaultPosition, 'Worship Leader');
  assert.equal(v.rules.people['Brittany Saunders'].maxPerMonth, 2);
  assert.equal(v.rules.people['Jenn Davis'].frequency, 'twice_a_month');
  assert.equal(v.rules.people['Catherine Peaden'].frequency, 'twice_a_month');
  assert.deepEqual(v.rules.people['Scott Lundin'].ignoreOtherAssignments, ['Cabin']);
  assert.equal(v.rules.people['Max Borden'].maxPerMonth, 5);
  assert.equal(v.rules.pairs.length, 2);
  assert.equal(v.rules.positionRules[0].positions.join('|'), 'Electric Guitar|Strings');
  assert.equal(v.rules.replacements[0].by, 'Max Borden');
  assert.equal(v.rules.replacements[0].maxPerMonth, 5);
});

test('validator rejects unknown fields, people, values and wrong folder', () => {
  const folder = { id: 'f1', name: 'Greer Students' };
  const roster = ['Alex Smith', 'Sam Jones'];
  const opts = { rosterNames: roster, allowedPositions: ['Vocals', 'Keys'], folderId: 'f1', folderName: 'Greer Students' };

  let v = validateRules({ schemaVersion: V, positions: ['Vocals'], bogus: true }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /Unknown top-level field: "bogus"/);

  v = validateRules({ schemaVersion: V, positions: ['Vocals'], people: { 'Nobody Here': { frequency: 'never' } } }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /Unknown person: "Nobody Here"/);

  v = validateRules({ schemaVersion: V, positions: ['Vocals'], people: { 'Alex Smith': { frequency: 'sometimes' } } }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /frequency/);

  v = validateRules({ schemaVersion: V, positions: ['Vocals'], people: { 'Alex Smith': { rule: 'free text' } } }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /Unknown field "rule"/);

  v = validateRules({ schemaVersion: V, folderId: 'other', positions: ['Vocals'] }, opts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /folder id/);

  v = validateRules({ schemaVersion: V, positions: ['Vocals'], pairs: [{ people: ['Alex Smith', 'Alex Smith'], rule: 'never_together' }] }, opts);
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

  const minimal = validateRules({ schemaVersion: V, positions: ['Vocals'] }, { rosterNames: [], allowedPositions: ['Vocals'], folderId: 'x' });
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

  // Max replaces Will as Worship Leader up to 5 services a month when available.
  const leaders = {};
  for (const row of out.rows) {
    const l = (out.schedule[row.key]['Worship Leader'] || [])[0];
    leaders[l] = (leaders[l] || 0) + 1;
  }
  assert.equal(leaders['Max Borden'], 4, JSON.stringify(leaders));
  assert.equal(leaders['Will Vaughan'] || 0, 0, JSON.stringify(leaders));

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

test('Rules list uses the team roster only; a non-team person picked from search is flagged and waits for re-sync', () => {
  const roster = [
    { name: 'Jenn Davis', personId: 'p1', positions: ['Vocals'] },
    { name: 'Chris Davis', personId: 'p2', positions: ['Drums'] },
    { name: 'Jenn Davis', personId: 'p3', positions: ['Vocals'] }, // same name on a second record: listed once
  ];
  const pcoPeople = [
    { id: 'p1', full_name: 'Jenn Davis' },
    { id: 'p2', full_name: 'Chris Davis' },
    { id: 'p3', full_name: 'Jenn Davis' },
    { id: 'p4', full_name: 'Jennifer Davis' },
    { id: 'p5', full_name: 'Christoper Davis' },
  ];

  // The list is built from the team roster only.
  assert.deepEqual(teamPeople(roster), ['Jenn Davis', 'Chris Davis']);

  // Rules people who are not on the team are flagged as pending, not listed as rows.
  const pickedRules = {
    'Jenn Davis': { frequency: 'no_limit' },
    'Jennifer Davis': { onTeam: false },
    'Christoper Davis': { onTeam: false },
  };
  const split = splitRulePeople(pickedRules, roster);
  assert.deepEqual(split.team, ['Jenn Davis', 'Chris Davis']);
  assert.deepEqual(split.pending, ['Jennifer Davis', 'Christoper Davis']);

  // Search shows team matches from the roster and outside matches from pco_people.
  const found = searchPeople({ roster, pcoPeople, query: 'davis', rulePeople: { 'Jenn Davis': {} } });
  assert.deepEqual(found.team, ['Jenn Davis', 'Chris Davis']);
  assert.deepEqual(found.outside, ['Jennifer Davis', 'Christoper Davis']);

  // Leader picks "Jennifer Davis" from search: a pending rule is kept, the search
  // no longer offers her, and the note flags her as not on the team.
  const rulePeople = { 'Jenn Davis': { frequency: 'no_limit' }, 'Jennifer Davis': { onTeam: false } };
  const afterPick = searchPeople({ roster, pcoPeople, query: 'jennifer', rulePeople });
  assert.deepEqual(afterPick.team, []);
  assert.deepEqual(afterPick.outside, []);
  assert.deepEqual(splitRulePeople(rulePeople, roster).pending, ['Jennifer Davis']);
  assert.match(
    teamNote('Jennifer Davis', 'Greer 9am & 11am Service'),
    /^Add Jennifer Davis to the team for Greer 9am & 11am Service in Planning Center so they show up automatically next time\.$/
  );

  const options = {
    rosterNames: teamPeople(roster),
    extraNames: pcoPeople.map((p) => p.full_name),
    allowedPositions: ['Vocals', 'Drums'],
    folderId: 'f1',
    folderName: 'Greer 9am & 11am Service',
  };
  let v = validateRules({ schemaVersion: V, positions: ['Vocals', 'Drums'], people: rulePeople }, options);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.ok(
    v.warnings.some((w) => /Jennifer Davis is not on the team in Planning Center/.test(w)),
    v.warnings.join('\n')
  );

  // After the leader adds Jennifer in Planning Center, a re-sync brings her into the
  // team roster: she leaves pending, gets a rules row, and the warning goes away.
  const rosterAfterSync = [...roster, { name: 'Jennifer Davis', personId: 'p4', positions: ['Vocals'] }];
  const splitAfter = splitRulePeople(rulePeople, rosterAfterSync);
  assert.ok(splitAfter.team.includes('Jennifer Davis'));
  assert.deepEqual(splitAfter.pending, []);
  v = validateRules(
    { schemaVersion: V, positions: ['Vocals', 'Drums'], people: rulePeople },
    { ...options, rosterNames: teamPeople(rosterAfterSync) }
  );
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.ok(!v.warnings.some((w) => /Jennifer Davis/.test(w)), v.warnings.join('\n'));
});

test('scheduler places only team roster people; non-team rule people are not scheduled or counted', () => {
  const folder = { id: 'students-2', name: 'Greer Students' };
  const roster = [
    { name: 'Alex Smith', personId: 's1', positions: ['Worship Leader', 'Vocals'] },
    { name: 'Riley Cole', personId: 's2', positions: ['Drums'] },
  ];
  const rules = emptyRules(folder, { positions: ['Worship Leader', 'Vocals', 'Drums'] });
  rules.people['Ghost Person'] = { frequency: 'every_week', positions: ['Drums'] };
  rules.people['Riley Cole'] = { frequency: 'once_a_month' };
  const plans = [
    {
      id: 'prev',
      date: '2026-01-25',
      title: '',
      times: [{ startsAt: '2026-01-25T14:00:00Z', endsAt: '2026-01-25T15:15:00Z' }],
      members: [{ name: 'Ghost Person', personId: 'ghost', position: 'Drums', status: 'confirmed' }],
    },
    {
      id: 'w1',
      date: '2026-02-01',
      title: '',
      times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:15:00Z' }],
      members: [],
    },
  ];
  const out = buildProposal({ month: '2026-02', folder, roster, rules, plans, peopleData: {} });
  // The non-team person has a position override and an every-week rule, but is never placed.
  for (const row of out.rows) {
    assert.ok(!(out.schedule[row.key].Drums || []).includes('Ghost Person'), `${row.date}: non-team person placed`);
  }
  assert.ok((out.schedule.w1.Drums || []).includes('Riley Cole'), 'team member should fill Drums');
  // Workload lists team roster people only.
  assert.ok(out.workload.some((w) => w.person === 'Riley Cole'));
  assert.ok(!out.workload.some((w) => w.person === 'Ghost Person'), 'non-team person must not be in workload');
  const checked = checkSchedule(out.schedule, hydrateContext(out, out.rules));
  assert.ok(!checked.workload.some((w) => w.person === 'Ghost Person'), 'non-team person must not be in live workload');
  // A non-team person on last month's plan does not count in previous workload.
  assert.equal(out.context.prevWorkload['Ghost Person'] || 0, 0);
  assert.equal(out.context.prevWorkload['Riley Cole'] || 0, 0);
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
  assert.match(describeRulesFormat(), /twice_a_month/);
  assert.match(describeRulesFormat(), /defaultPosition/);
  assert.match(describeRulesFormat(), /ignoreOtherAssignments/);
  assert.match(describeRulesFormat(), /1 to 10/);
  assert.match(prompt, /defaultPosition/);
  assert.match(prompt, /ignoreOtherAssignments/);
  assert.match(prompt, /twice_a_month/);
  assert.match(prompt, /"schemaVersion": 2/);
});

test('campus grouping from name prefix, override, and whole-campus toggle', () => {
  const folders = [
    { id: '1', name: 'Greer 9am & 11am Service' },
    { id: '2', name: 'greer Students' },
    { id: '3', name: 'Pelham Worship' },
    { id: '4', name: 'Pelham Kids' },
    { id: '5', name: '9am Service' },
    { id: '6', name: 'Special Events', campus: 'Pelham' },
    { id: '7', name: 'Greer Students', campus: 'Greenville' },
  ];
  assert.equal(folderCampus({ name: 'Greer Students', campus: 'Greenville' }), 'Greenville');
  assert.equal(folderCampus({ name: 'Greer Students', campus: '   ' }), 'Greer');
  assert.equal(folderCampus({ name: '9am Service' }), '9am Service');
  assert.equal(folderCampus({ name: '' }), 'Other folders');
  const tree = buildCampusTree(folders);
  const byName = Object.fromEntries(tree.map((g) => [g.campus, g.folders.map((f) => f.id).sort()]));
  assert.deepEqual(byName['Greer'], ['1', '2']);
  assert.deepEqual(byName['Pelham'], ['3', '4', '6']);
  assert.deepEqual(byName['Greenville'], ['7']);
  assert.deepEqual(byName['9am Service'], ['5']);

  const pelhamIds = tree.find((g) => g.campus === 'Pelham').folders.map((f) => f.id);
  assert.equal(campusSelectionState(pelhamIds, []), 'none');
  assert.equal(campusSelectionState(pelhamIds, ['3']), 'some');
  assert.equal(campusSelectionState(pelhamIds, ['3', '4']), 'some');
  assert.equal(campusSelectionState(pelhamIds, ['3', '4', '6']), 'all');

  // One click ticks every folder in the campus and keeps other selections.
  const ticked = toggleCampusSelection(['1'], pelhamIds, true);
  assert.deepEqual([...ticked].sort(), ['1', '3', '4', '6']);
  // One click clears every folder in the campus and keeps other selections.
  const cleared = toggleCampusSelection(ticked, pelhamIds, false);
  assert.deepEqual(cleared, ['1']);
});

test('ignoreOtherAssignments removes conflicts and previous-month workload for matching team or position', () => {
  assert.equal(matchesIgnoredAssignment(['Cabin'], { teamName: 'Cabin', position: 'Tech' }), true);
  assert.equal(matchesIgnoredAssignment(['cabin'], { teamName: 'Greer Students Band', position: 'Cabin' }), true);
  assert.equal(matchesIgnoredAssignment(['Cabin'], { teamName: 'Greer Students Band', position: 'Drums' }), false);
  assert.equal(matchesIgnoredAssignment([], { teamName: 'Cabin' }), false);

  const folder = { id: 'stu-ignore', name: 'Greer Students' };
  const roster = [
    { name: 'Scott Lundin', personId: 's1', positions: ['Bass Guitar'] },
    { name: 'Alex Smith', personId: 's2', positions: ['Worship Leader'] },
  ];
  const makeRules = (ignore) => {
    const rules = emptyRules(folder, { positions: ['Worship Leader', 'Bass Guitar'] });
    rules.people['Scott Lundin'] = { frequency: 'every_week' };
    rules.people['Alex Smith'] = { frequency: 'every_week' };
    if (ignore) rules.people['Scott Lundin'].ignoreOtherAssignments = ignore;
    return rules;
  };
  const plans = [
    {
      id: 'prev',
      date: '2026-01-25',
      title: '',
      times: [{ startsAt: '2026-01-25T14:00:00Z', endsAt: '2026-01-25T15:15:00Z' }],
      members: [{ name: 'Scott Lundin', personId: 's1', position: 'Cabin', teamName: 'Cabin', status: 'confirmed' }],
    },
    {
      id: 'w1',
      date: '2026-02-01',
      title: '',
      times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:15:00Z' }],
      members: [],
    },
  ];
  const cabinCommitment = {
    date: '2026-02-01',
    status: 'confirmed',
    serviceTypeId: 'other-service',
    serviceTypeName: 'Greer Men',
    teamName: 'Cabin',
    position: 'Cabin',
    times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:15:00Z' }],
  };
  const peopleData = { 'Scott Lundin': { commitments: [cabinCommitment] } };

  // Without the rule: Scott's Cabin commitment is a conflict and counts in workload.
  const before = buildProposal({ month: '2026-02', folder, roster, rules: makeRules(null), plans, peopleData });
  assert.ok(before.violations.some((v) => /Scott Lundin/.test(v.message || '') && /commitment|conflict/i.test(v.message || '')), JSON.stringify(before.violations, null, 2));
  assert.equal(before.context.prevWorkload['Scott Lundin'], 1);

  // With ['Cabin']: skipped in availability, no conflict or other commitment shown,
  // and not counted in previous-month workload for this folder.
  const after = buildProposal({ month: '2026-02', folder, roster, rules: makeRules(['cabin']), plans, peopleData });
  const av = after.context.availability['Scott Lundin']['2026-02-01'];
  assert.deepEqual(av.actualConflicts, []);
  assert.deepEqual(av.otherCommitments, []);
  assert.deepEqual(av.potentialConflicts, []);
  assert.equal(after.context.sourceCounts.planningCenterCommitments, 0);
  assert.ok(!after.violations.some((v) => /Cabin/.test(v.message || '')), JSON.stringify(after.violations, null, 2));
  assert.equal(after.context.prevWorkload['Scott Lundin'], 0);
  assert.ok((after.schedule.w1['Bass Guitar'] || []).includes('Scott Lundin'), 'Scott should fill Bass Guitar');

  // A different assignment is still a conflict.
  const otherCommit = { ...cabinCommitment, teamName: 'Greer Students Band', position: 'Drums' };
  const other = buildProposal({
    month: '2026-02', folder, roster, rules: makeRules(['Cabin']), plans,
    peopleData: { 'Scott Lundin': { commitments: [otherCommit] } },
  });
  assert.equal(other.context.availability['Scott Lundin']['2026-02-01'].actualConflicts.length, 1);
  assert.ok(other.violations.some((v) => /Scott Lundin/.test(v.message || '') && /commitment|conflict/i.test(v.message || '')));
  // The live check also skips ignored assignments.
  const hydrated = hydrateContext(after, after.rules);
  const checkedIgnored = checkSchedule(after.schedule, hydrated);
  assert.ok(!checkedIgnored.violations.some((v) => /Cabin/.test(v.message || '')));
});

test('twice_a_month caps a person at 2 services a month', () => {
  const folder = { id: 'stu-twice', name: 'Greer Students' };
  const roster = [
    { name: 'Sam Jones', personId: 's1', positions: ['Keys'] },
    { name: 'Pat Kim', personId: 's3', positions: ['Keys'] },
    { name: 'Alex Smith', personId: 's2', positions: ['Worship Leader'] },
  ];
  const rules = emptyRules(folder, { positions: ['Worship Leader', 'Keys'] });
  rules.people['Sam Jones'] = { frequency: 'twice_a_month' };
  rules.people['Pat Kim'] = { frequency: 'every_other_week' };
  rules.people['Alex Smith'] = { frequency: 'every_week' };
  const dates = ['2026-02-01', '2026-02-08', '2026-02-15', '2026-02-22'];
  const plans = dates.map((d, i) => ({
    id: `w${i + 1}`, date: d, title: '',
    times: [{ startsAt: `${d}T14:00:00Z`, endsAt: `${d}T15:15:00Z` }], members: [],
  }));
  const out = buildProposal({ month: '2026-02', folder, roster, rules, plans, peopleData: {} });
  const served = out.rows.filter((r) => (out.schedule[r.key]['Keys'] || []).includes('Sam Jones'));
  assert.equal(served.length, 2, `Sam served ${served.length} times`);
  assert.equal(out.summary.critical, 0, JSON.stringify(out.violations, null, 2));
  for (const row of out.rows) {
    assert.ok((out.schedule[row.key]['Keys'] || []).length >= 1, `${row.date} missing Keys`);
  }

  // Manual edit over the cap is a critical violation.
  const edited = JSON.parse(JSON.stringify(out.schedule));
  const extra = out.rows.find((r) => !(out.schedule[r.key]['Keys'] || []).includes('Sam Jones'));
  edited[extra.key]['Keys'] = ['Sam Jones'];
  const checked = checkSchedule(edited, hydrateContext(out, out.rules));
  assert.ok(checked.violations.some((v) => v.severity === 'critical' && v.person === 'Sam Jones' && /at most 2 times/i.test(v.message || '')), JSON.stringify(checked.violations, null, 2));

  assert.equal(validateRules({ schemaVersion: V, positions: ['Keys'], people: { 'Sam Jones': { frequency: 'twice_a_month' } } }, { rosterNames: ['Sam Jones'], allowedPositions: ['Keys'], folderId: folder.id }).ok, true);
  assert.equal(validateRules({ schemaVersion: V, positions: ['Keys'], people: { 'Sam Jones': { frequency: 'three_a_month' } } }, { rosterNames: ['Sam Jones'], allowedPositions: ['Keys'], folderId: folder.id }).ok, false);
});

test('defaultPosition strongly prefers that person in that position and flags other positions', () => {
  const folder = { id: 'stu-default-pos', name: 'Greer Students' };
  const roster = [
    { name: 'Alex Smith', personId: 's1', positions: ['Worship Leader', 'Vocals'] },
    { name: 'Jordan Lee', personId: 's2', positions: ['Vocals'] },
  ];
  const rules = emptyRules(folder, { positions: ['Worship Leader', 'Vocals'] });
  rules.people['Alex Smith'] = { frequency: 'every_week', defaultPosition: 'Worship Leader' };
  rules.people['Jordan Lee'] = { frequency: 'every_week' };
  const plans = [{
    id: 'w1', date: '2026-02-01', title: '',
    times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:15:00Z' }], members: [],
  }];
  const out = buildProposal({ month: '2026-02', folder, roster, rules, plans, peopleData: {} });
  assert.deepEqual(out.schedule.w1['Worship Leader'], ['Alex Smith']);
  assert.deepEqual(out.schedule.w1['Vocals'], ['Jordan Lee']);
  assert.equal(out.summary.critical, 0, JSON.stringify(out.violations, null, 2));

  // Manual edit moving Alex off his default position is flagged (soft).
  const edited = JSON.parse(JSON.stringify(out.schedule));
  edited.w1['Worship Leader'] = [];
  edited.w1['Vocals'] = ['Alex Smith', 'Jordan Lee'];
  const checked = checkSchedule(edited, hydrateContext(out, out.rules));
  assert.ok(checked.violations.some((v) => v.category === 'Default position' && v.person === 'Alex Smith' && v.severity !== 'critical'), JSON.stringify(checked.violations, null, 2));

  // Validation: known position accepted, unknown rejected.
  const opts = { rosterNames: ['Alex Smith', 'Jordan Lee'], allowedPositions: ['Worship Leader', 'Vocals'], folderId: folder.id };
  assert.equal(validateRules({ schemaVersion: V, positions: ['Worship Leader', 'Vocals'], people: { 'Alex Smith': { defaultPosition: 'Worship Leader' } } }, opts).ok, true);
  const bad = validateRules({ schemaVersion: V, positions: ['Worship Leader', 'Vocals'], people: { 'Alex Smith': { defaultPosition: 'Drums' } } }, opts);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(' '), /defaultPosition/);
});

test('replacement monthly limit is editable and blockouts keep the replacement off those dates', () => {
  const base = greerInput();
  const withLimit = (limit) => {
    const rules = JSON.parse(JSON.stringify(base.rules));
    rules.replacements = rules.replacements.filter((r) => r.for === 'Will Vaughan' && r.by === 'Max Borden');
    rules.replacements[0].maxPerMonth = limit;
    return rules;
  };
  const leadCount = (out) => out.rows.filter((r) => (out.schedule[r.key]['Worship Leader'] || []).includes('Max Borden')).length;

  const two = buildProposal({ ...base, rules: withLimit(2) });
  assert.equal(leadCount(two), 2, 'Max should lead 2 services with a 2-service limit');
  assert.equal(two.summary.critical, 0, JSON.stringify(two.violations, null, 2));

  const five = buildProposal({ ...base, rules: withLimit(5) });
  assert.equal(leadCount(five), 4, 'Max should lead all 4 services with a 5-service limit');
  assert.equal(five.summary.critical, 0, JSON.stringify(five.violations, null, 2));

  // Max's Planning Center blockout still keeps him off the blocked date.
  const blocked = buildProposal({
    ...base,
    rules: withLimit(5),
    peopleData: {
      'Max Borden': {
        blockouts: [{
          start: '2026-01-11T00:00:00Z', end: '2026-01-12T00:00:00Z',
          reason: 'Out of town', confirmed: true,
        }],
      },
    },
  });
  const p2 = blocked.rows.find((r) => r.date === '2026-01-11');
  assert.ok(!(blocked.schedule[p2.key]['Worship Leader'] || []).includes('Max Borden'), 'Max must not lead on a blocked date');
  assert.equal(leadCount(blocked), 3, 'Max leads the 3 unblocked services');
  assert.equal(blocked.summary.critical, 0, JSON.stringify(blocked.violations, null, 2));

  // Validation: limit 1..10 accepted, outside rejected.
  const folder = { id: 'f1', name: 'Greer Students' };
  const opts = { rosterNames: ['Alex Smith', 'Sam Jones'], allowedPositions: ['Vocals'], folderId: 'f1' };
  const mk = (n) => ({ schemaVersion: V, positions: ['Vocals'], replacements: [{ for: 'Alex Smith', by: 'Sam Jones', position: 'Vocals', maxPerMonth: n }] });
  assert.equal(validateRules(mk(5), opts).ok, true);
  assert.equal(validateRules(mk(10), opts).ok, true);
  assert.equal(validateRules(mk(11), opts).ok, false);
  assert.equal(validateRules(mk(0), opts).ok, false);
});

test('schemaVersion 2: old files are rejected on import; stored v1 rules migrate cleanly', () => {
  const folder = { id: 'greer-1', name: 'Greer 9am & 11am Service' };
  const old = {
    schemaVersion: 1,
    folderId: 'greer-1',
    folderName: folder.name,
    positions: ['Bass Guitar', 'Drums', 'Keys', 'Vocals', 'Worship Leader', 'Host'],
    requiredPositions: ['Keys', 'Vocals', 'Worship Leader'],
    defaults: { frequency: 'once_a_month' },
    people: {
      'Will Vaughan': { frequency: 'every_week', priority: true, exemptRest: true, note: 'Default worship leader.' },
      'Max Borden': { frequency: 'once_a_month', note: 'Leads in place of Will Vaughan once a month when available; otherwise plays keys.' },
      'Jenn Davis': { frequency: 'no_limit', note: 'Vocals. Never with Chris Davis except last resort.' },
      'Catherine Peaden': { frequency: 'no_limit', note: 'Vocals. More than two services a month should be avoided.' },
      'Todd Singletary': { frequency: 'never' },
    },
    pairs: [],
    positionRules: [],
    replacements: [{ for: 'Will Vaughan', by: 'Max Borden', position: 'Worship Leader', when: 'when_available', maxPerMonth: 1, note: 'old' }],
    preferences: [],
  };
  const names = ['Will Vaughan', 'Max Borden', 'Jenn Davis', 'Catherine Peaden', 'Todd Singletary', 'Scott Lundin'];
  const opts = { rosterNames: names, allowedPositions: old.positions, folderId: 'greer-1', folderName: folder.name };

  // Old schemaVersion is rejected by the validator.
  const vOld = validateRules(old, opts);
  assert.equal(vOld.ok, false);
  assert.match(vOld.errors.join(' '), /schemaVersion/);

  const migrated = migrateRules(old, folder);
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.people['Jenn Davis'].frequency, 'twice_a_month');
  assert.equal(migrated.people['Catherine Peaden'].frequency, 'twice_a_month');
  assert.equal(migrated.people['Catherine Peaden'].note, 'Vocals. Up to twice a month.');
  assert.equal(migrated.people['Will Vaughan'].defaultPosition, 'Worship Leader');
  assert.equal(migrated.people['Max Borden'].frequency, 'no_limit');
  assert.equal(migrated.people['Max Borden'].maxPerMonth, 5);
  assert.deepEqual(migrated.people['Scott Lundin'].ignoreOtherAssignments, ['Cabin']);
  assert.equal(migrated.people['Todd Singletary'].frequency, 'never', 'custom values are kept');
  assert.equal(migrated.replacements[0].maxPerMonth, 5);
  assert.equal(migrateRules(migrated, folder), migrated, 'migration is idempotent');
  const vNew = validateRules(migrated, opts);
  assert.equal(vNew.ok, true, JSON.stringify(vNew.errors));

  // Non-Greer folders only get the version bump.
  const other = migrateRules({ schemaVersion: 1, people: { 'Alex Smith': { frequency: 'no_limit' } } }, { id: 's', name: 'Greer Students' });
  assert.equal(other.schemaVersion, 2);
  assert.equal(other.people['Alex Smith'].frequency, 'no_limit');
  assert.equal(other.people['Scott Lundin'], undefined);

  // Validation of the new person fields.
  const pOpts = { rosterNames: ['Alex Smith'], allowedPositions: ['Vocals', 'Keys'], folderId: 'f1' };
  let v = validateRules({ schemaVersion: V, positions: ['Vocals', 'Keys'], people: { 'Alex Smith': { ignoreOtherAssignments: 'Cabin' } } }, pOpts);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /ignoreOtherAssignments/);
  v = validateRules({ schemaVersion: V, positions: ['Vocals', 'Keys'], people: { 'Alex Smith': { ignoreOtherAssignments: ['Cabin', 'cabin', '  '] } } }, pOpts);
  assert.equal(v.ok, false, 'empty text is rejected');
  v = validateRules({ schemaVersion: V, positions: ['Vocals', 'Keys'], people: { 'Alex Smith': { ignoreOtherAssignments: ['Cabin', 'cabin'] } } }, pOpts);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.deepEqual(v.rules.people['Alex Smith'].ignoreOtherAssignments, ['Cabin']);
  const changes = diffRules({ schemaVersion: V, people: {} }, { schemaVersion: V, people: { 'Alex Smith': { defaultPosition: 'Keys', ignoreOtherAssignments: ['Cabin'] } } });
  assert.ok(changes.some((c) => /default position: Keys/.test(c)), changes.join('\n'));
  assert.ok(changes.some((c) => /ignores other assignments: Cabin/.test(c)), changes.join('\n'));
});
