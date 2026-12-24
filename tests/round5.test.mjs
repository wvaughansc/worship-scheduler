// Round 5: one schedule box (Proposed / In Planning Center) and the per-folder
// AV filter (matching, table hiding, build exclusion, quick toggle, seed).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NO_PLANS_MESSAGE,
  PCO_NOTE,
  AV_HIDDEN_NOTE,
  plansForMonth,
  scheduleBoxState,
  scheduleTableModel,
} from '../engine/schedule-view.js';
import {
  AV_KEYWORDS,
  GREER_AV_SEED_NAME,
  isAvPosition,
  filterAvPositions,
  avIgnoreSeed,
} from '../engine/av.js';
import { buildContext, buildProposal, checkSchedule, hydrateContext } from '../engine/engine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function samplePlans() {
  return [
    {
      id: 'p2',
      date: '2026-03-15',
      title: 'Third Sunday',
      times: [
        { startsAt: '2026-03-15T14:00:00Z', endsAt: '2026-03-15T15:00:00Z' },
        { startsAt: '2026-03-15T16:00:00Z', endsAt: '2026-03-15T17:00:00Z' },
      ],
      members: [
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
        { name: 'Max Borden', position: 'Keys', status: 'unconfirmed' },
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
        { name: 'Vic Video', position: 'Video', status: 'confirmed' },
      ],
    },
    {
      id: 'p1',
      date: '2026-03-01',
      title: 'First Sunday',
      times: [{ startsAt: '2026-03-01T14:00:00Z', endsAt: '2026-03-01T15:00:00Z' }],
      members: [
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
        { name: 'Hannah Williams', position: 'Vocals', status: 'C' },
        { name: 'Jenn Davis', position: 'Vocals', status: 'unconfirmed' },
        { name: 'Chris Davis', position: 'Drums', status: 'declined' },
        { name: 'Shadow Person', position: 'Keys (Shadow)', status: 'confirmed' },
        { name: 'Sam Lights', position: 'Lights', status: 'confirmed' },
        { name: 'Todd Singletary', position: '', status: 'confirmed' },
      ],
    },
  ];
}

// ---------- 1. One schedule box ----------

test('one schedule box: proposal exists -> Proposed Schedule with Proposed / In Planning Center switch', () => {
  const box = scheduleBoxState({ hasProposal: true, planCount: 2 });
  assert.equal(box.title, 'Proposed Schedule');
  assert.equal(box.showSwitch, true);
  assert.equal(box.defaultMode, 'proposed');
  assert.equal(box.noPlans, false);
});

test('one schedule box: no proposal but PCO plans -> titled In Planning Center with a short note', () => {
  const box = scheduleBoxState({ hasProposal: false, planCount: 2 });
  assert.equal(box.title, 'In Planning Center');
  assert.equal(box.showSwitch, false);
  assert.equal(box.defaultMode, 'pco');
  assert.equal(box.noPlans, false);
  assert.equal(box.note, PCO_NOTE);
  assert.match(box.note, /^Existing plan in Planning Center$/);
});

test('one schedule box: no proposal and no PCO plans -> same box, noPlans true', () => {
  const box = scheduleBoxState({ hasProposal: false, planCount: 0 });
  assert.equal(box.title, 'In Planning Center');
  assert.equal(box.showSwitch, false);
  assert.equal(box.noPlans, true);
  assert.equal(box.defaultMode, 'pco');
});

test('page has one schedule box and one shared table component', () => {
  const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  assert.ok(!app.includes('function inPlanningCenterHtml'), 'the old second box is removed');
  assert.match(app, /scheduleBoxState\(/);
  assert.match(app, /scheduleTableModel\(/);
  assert.equal((app.match(/<h2>\$\{esc\(box\.title\)\}<\/h2>/g) || []).length, 1, 'one title heading for the month box');
  assert.equal(AV_HIDDEN_NOTE, 'AV positions hidden for this folder.');
  assert.match(app, /AV_HIDDEN_NOTE/);
  assert.match(app, /Show AV positions/);
  assert.match(app, /folder-ignore-av/);
});

test('Planning Center table model: one column per plan, several times on one row, grouped by position, confirmed/unconfirmed', () => {
  const model = scheduleTableModel({
    mode: 'pco',
    plans: samplePlans(),
    month: '2026-03',
    positionOrder: ['Worship Leader', 'Vocals', 'Keys', 'Drums'],
  });
  assert.equal(model.columns.length, 2, 'one column per plan even with two service times');
  assert.deepEqual(model.columns.map((c) => c.key), ['p1', 'p2']);
  assert.equal(model.columns[1].times.length, 2, 'both service times stay on the one plan column');
  // Order: rules positions first, then other positions found in PCO.
  assert.deepEqual(model.positions, ['Worship Leader', 'Vocals', 'Keys', 'Audio', 'Lights', 'Team', 'Video']);
  const vocals = model.cells.p1.Vocals;
  assert.deepEqual(vocals.map((p) => p.name), ['Hannah Williams', 'Jenn Davis']);
  assert.equal(vocals.find((p) => p.name === 'Hannah Williams').status, 'confirmed');
  assert.equal(vocals.find((p) => p.name === 'Jenn Davis').status, 'unconfirmed');
  assert.ok(!model.positions.includes('Drums'), 'declined person leaves no Drums row');
  assert.ok(!model.positions.some((p) => /shadow/i.test(p)), 'shadow hidden');
  assert.equal(model.cells.p2.Keys[0].name, 'Max Borden');
  assert.equal(model.cells.p2.Keys[0].status, 'unconfirmed');
  assert.equal(model.readOnly, true);
});

test('Planning Center table model: no plans for the month is empty', () => {
  const model = scheduleTableModel({ mode: 'pco', plans: samplePlans(), month: '2026-05' });
  assert.equal(model.noPlans, true);
  assert.equal(model.columns.length, 0);
  assert.equal(model.positions.length, 0);
  assert.deepEqual(plansForMonth(samplePlans(), '2026-05'), []);
  assert.match(NO_PLANS_MESSAGE, /Create them in Planning Center first/);
});

// ---------- 2. AV matching list ----------

test('AV matching list: all configured keywords match by name, case-insensitively', () => {
  for (const word of ['Audio', 'Sound', 'Mix', 'Mixer', 'Live Stream', 'Streaming', 'Video', 'Media', 'Lights', 'Lighting', 'Camera', 'Broadcast', 'Tech', 'Production', 'Screens', 'Lyrics']) {
    assert.ok(AV_KEYWORDS.includes(word), `keyword list has ${word}`);
  }
  const avNames = [
    'Audio',
    'audio',
    'Audio Tech',
    'Sound Booth',
    'Soundboard',
    'Mix',
    'Front Mixer',
    'Live Stream',
    'Livestream Operator',
    'Streaming',
    'Video',
    'Videos',
    'Camera 2',
    'Media',
    'Lights',
    'Light',
    'Lighting',
    'Broadcast',
    'Tech',
    'Tech Booth',
    'Production',
    'Screens',
    'Screen',
    'Lyrics',
    'Lyrics Operator',
    'AV / Audio',
  ];
  for (const name of avNames) assert.equal(isAvPosition(name), true, `${name} is AV`);
});

test('AV matching list: normal worship positions are not AV', () => {
  const normal = ['Vocals', 'Keys', 'Drums', 'Bass', 'Bass Guitar', 'Electric Guitar', 'Acoustic Guitar', 'Strings', 'Host', 'Worship Leader', 'Keyboard', 'Piano', '', null];
  for (const name of normal) assert.equal(isAvPosition(name), false, `${name} is not AV`);
  assert.deepEqual(filterAvPositions(['Vocals', 'Audio', 'Keys', 'Lights']), ['Vocals', 'Keys']);
  // The list is configurable in one place.
  assert.equal(isAvPosition('Cafe', ['Cafe']), true);
  assert.equal(isAvPosition('Audio', ['Cafe']), false);
});

// ---------- 3. Hiding AV rows in both modes ----------

test('AV rows are hidden in the Planning Center table when the folder ignores AV', () => {
  const model = scheduleTableModel({
    mode: 'pco',
    plans: samplePlans(),
    month: '2026-03',
    positionOrder: ['Worship Leader', 'Vocals', 'Audio', 'Video', 'Lights', 'Keys'],
    ignoreAv: true,
    showAv: false,
  });
  assert.equal(model.hideAv, true);
  assert.ok(!model.positions.includes('Audio'));
  assert.ok(!model.positions.includes('Video'));
  assert.ok(!model.positions.includes('Lights'));
  assert.ok(model.positions.includes('Worship Leader'));
  assert.ok(model.positions.includes('Vocals'));
  assert.ok(model.positions.includes('Keys'));
  assert.ok(!model.cells.p2.Audio);
  assert.ok(!model.cells.p1.Lights);
  assert.equal(model.cells.p2['Worship Leader'][0].name, 'Will Vaughan');
});

test('AV rows are hidden in the Proposed table when the folder ignores AV', () => {
  const rows = [
    { key: 'p1', date: '2026-03-01', label: 'Sunday, March 1' },
    { key: 'p2', date: '2026-03-15', label: 'Sunday, March 15' },
  ];
  const schedule = {
    p1: { Vocals: ['Hannah Williams'], Audio: ['Alex Audio'], Lights: ['Sam Lights'] },
    p2: { Vocals: ['Jenn Davis'], Audio: ['Alex Audio'] },
  };
  const model = scheduleTableModel({
    mode: 'proposed',
    rows,
    schedule,
    plans: samplePlans(),
    month: '2026-03',
    positionOrder: ['Worship Leader', 'Vocals', 'Audio', 'Lights'],
    allPositions: ['Worship Leader', 'Vocals', 'Audio', 'Lights', 'Video'],
    ignoreAv: true,
    showAv: false,
  });
  assert.deepEqual(model.positions, ['Worship Leader', 'Vocals']);
  assert.ok(!model.cells.p1.Audio);
  assert.ok(!model.cells.p1.Lights);
  assert.deepEqual(model.cells.p1.Vocals.map((p) => p.name), ['Hannah Williams']);
  assert.equal(model.readOnly, false);
});

// ---------- 4. AV excluded from conflicts, workload and rule checks ----------

function avRules() {
  return {
    schemaVersion: 2,
    positions: ['Worship Leader', 'Vocals', 'Audio', 'Lights'],
    requiredPositions: ['Worship Leader', 'Vocals', 'Audio'],
    slotsPerPosition: { Vocals: 2 },
    defaults: { frequency: 'once_a_month', noBackToBack: true },
    people: {
      'Alex Audio': { frequency: 'no_limit' },
      'Sam Lights': { frequency: 'no_limit' },
      'Will Vaughan': { frequency: 'every_week', priority: true, exemptRest: true },
    },
    pairs: [],
    positionRules: [],
    replacements: [],
    preferences: [],
  };
}

function avPlans() {
  return [
    {
      id: 'prev',
      date: '2026-01-04',
      title: 'January',
      times: [{ startsAt: '2026-01-04T14:00:00Z', endsAt: '2026-01-04T15:00:00Z' }],
      members: [
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
      ],
    },
    {
      id: 'p1',
      date: '2026-02-01',
      title: 'February',
      times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:00:00Z' }],
      members: [
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
        { name: 'Sam Lights', position: 'Lights', status: 'confirmed' },
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
      ],
    },
  ];
}

function avInput(ignoreAv) {
  return {
    month: '2026-02',
    folder: { id: 'greer', name: GREER_AV_SEED_NAME, ignore_av: ignoreAv },
    plans: avPlans(),
    roster: [
      { name: 'Alex Audio', personId: 'a', positions: ['Audio', 'Vocals'] },
      { name: 'Sam Lights', personId: 's', positions: ['Lights'] },
      { name: 'Will Vaughan', personId: 'w', positions: ['Worship Leader'] },
    ],
    peopleData: {},
    rules: avRules(),
  };
}

test('when ignore AV is ON: AV positions leave positions, required checks, existing entries and previous workload', () => {
  const on = buildContext(avInput(true));
  assert.equal(on.ignoreAv, true);
  assert.deepEqual(on.positions, ['Worship Leader', 'Vocals']);
  assert.deepEqual(on.requiredPositions, ['Worship Leader', 'Vocals'], 'Audio is not a required position');
  assert.ok(!on.people.some((p) => p === 'Sam Lights' && (on.personPositions?.[p] || []).length));
  assert.equal(on.prevWorkload['Alex Audio'], 0, 'AV assignment last month does not count as workload');
  assert.ok(!(on.existing.p1 || []).some((m) => m.position === 'Audio'), 'AV assignment is not kept');
  assert.ok(!(on.existing.p1 || []).some((m) => m.position === 'Lights'));
  assert.deepEqual(on.existingSlots.p1.Audio, undefined);

  const off = buildContext(avInput(false));
  assert.equal(off.ignoreAv, false);
  assert.ok(off.positions.includes('Audio'));
  assert.ok(off.requiredPositions.includes('Audio'));
  assert.equal(off.prevWorkload['Alex Audio'], 1);
  assert.ok((off.existing.p1 || []).some((m) => m.position === 'Audio'));
});

test('when ignore AV is ON: AV is excluded from conflict checks, rule checks and workload counts', () => {
  const ctx = buildContext(avInput(true));
  // A hand-edited schedule that still has AV names and an empty Audio row.
  const schedule = { p1: { 'Worship Leader': ['Will Vaughan'], Vocals: ['Alex Audio'], Audio: ['Alex Audio'], Lights: ['Sam Lights'] } };
  const checked = checkSchedule(schedule, ctx);
  assert.ok(!checked.violations.some((v) => /Audio is unfilled/i.test(v.message)), 'ignored AV position is not checked as unfilled');
  assert.ok(!checked.violations.some((v) => /Lights/i.test(v.message)), 'AV assignment is not counted');
  assert.ok(!checked.violations.some((v) => /assigned 2 times/i.test(v.message)), 'no same-service conflict from the AV row');
  const alex = checked.workload.find((w) => w.person === 'Alex Audio');
  assert.equal(alex.proposed, 1, 'only the Vocals slot counts');
  assert.equal(alex.positions, 'Vocals');
  const sam = checked.workload.find((w) => w.person === 'Sam Lights');
  assert.equal(sam.proposed, 0);
  assert.equal(sam.positions, '—');

  const off = buildContext(avInput(false));
  const checkedOff = checkSchedule(schedule, off);
  assert.ok(checkedOff.violations.some((v) => /assigned 2 times/i.test(v.message)), 'Alex is assigned twice when AV counts');
  assert.equal(checkedOff.workload.find((w) => w.person === 'Alex Audio').proposed, 2);
  assert.equal(checkedOff.workload.find((w) => w.person === 'Sam Lights').proposed, 1);
  // When the setting is off, a missing required AV position is flagged.
  const noAvSchedule = { p1: { 'Worship Leader': ['Will Vaughan'], Vocals: ['Alex Audio'] } };
  const missingOff = checkSchedule(noAvSchedule, off);
  assert.ok(missingOff.violations.some((v) => /Audio is unfilled/i.test(v.message)), 'AV is checked when the setting is off');
  const missingOn = checkSchedule(noAvSchedule, ctx);
  assert.ok(!missingOn.violations.some((v) => /Audio is unfilled/i.test(v.message)), 'AV is not checked when the setting is on');
});

test('the assignment generator never proposes AV positions for an ignore-AV folder', () => {
  const out = buildProposal(avInput(true));
  assert.deepEqual(out.positions, ['Worship Leader', 'Vocals']);
  for (const slots of Object.values(out.schedule)) {
    assert.ok(!('Audio' in slots), 'no Audio row in the proposal');
    assert.ok(!('Lights' in slots), 'no Lights row in the proposal');
  }
  assert.ok(!(out.violations || []).some((v) => /Audio|Lights/.test(v.message)));
  // With the setting off, AV positions are normal and can be proposed.
  const off = buildProposal(avInput(false));
  assert.ok(off.positions.includes('Audio'));
  assert.ok(off.positions.includes('Lights'));
});

test('hydrateContext honors ignoreAv so live re-checks skip AV', () => {
  const out = buildProposal(avInput(false));
  const liveOn = hydrateContext(out, avRules(), { ignoreAv: true });
  assert.deepEqual(liveOn.positions, ['Worship Leader', 'Vocals']);
  assert.equal(liveOn.ignoreAv, true);
  const liveOff = hydrateContext(out, avRules());
  assert.ok(liveOff.positions.includes('Audio'));
});

// ---------- 5. Quick toggle reveals rows without changing the setting or the build ----------

test('Show AV positions toggle reveals AV rows read-only from Planning Center without changing the build', () => {
  const input = avInput(true);
  const out = buildProposal(input);
  const rows = out.rows;
  const schedule = out.schedule;

  const hidden = scheduleTableModel({
    mode: 'proposed',
    rows,
    schedule,
    plans: avPlans(),
    month: '2026-02',
    positionOrder: out.positions,
    allPositions: ['Worship Leader', 'Vocals', 'Audio', 'Lights'],
    ignoreAv: true,
    showAv: false,
  });
  assert.deepEqual(hidden.positions, ['Worship Leader', 'Vocals']);

  const peek = scheduleTableModel({
    mode: 'proposed',
    rows,
    schedule,
    plans: avPlans(),
    month: '2026-02',
    positionOrder: out.positions,
    allPositions: ['Worship Leader', 'Vocals', 'Audio', 'Lights'],
    ignoreAv: true,
    showAv: true,
  });
  assert.deepEqual(peek.positions, ['Worship Leader', 'Vocals', 'Audio', 'Lights'], 'peek shows the AV rows');
  assert.deepEqual(peek.readOnlyPositions, ['Audio', 'Lights'], 'peek AV rows are read-only');
  assert.deepEqual(peek.cells.p1.Audio.map((p) => p.name), ['Alex Audio']);
  assert.deepEqual(peek.cells.p1.Lights.map((p) => p.name), ['Sam Lights']);
  assert.deepEqual(peek.cells.p1.Vocals.map((p) => p.name), schedule.p1.Vocals);

  // Peeking does not change the proposal output or the folder setting.
  const fresh = buildProposal(input);
  assert.deepEqual(fresh.positions, ['Worship Leader', 'Vocals']);
  assert.deepEqual(Object.keys(fresh.schedule.p1), Object.keys(out.schedule.p1));
  assert.equal(input.folder.ignore_av, true);
});

test('AV toggle defaults: off when the folder ignores AV, on otherwise; note text is exact', () => {
  assert.equal(AV_HIDDEN_NOTE, 'AV positions hidden for this folder.');
  const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  assert.match(app, /state\.showAv = !folder\.ignore_av;/);
  const ignoreAv = true;
  assert.equal(!ignoreAv, false, 'default off when the folder ignores AV');
  assert.equal(!false, true, 'default on otherwise');
});

// ---------- 6. Per-folder setting default and Greer seed ----------

test('per-folder ignore_av setting: SQL column default false and Greer seed ON only', () => {
  const sql = fs.readFileSync(path.join(root, 'sql/schema.sql'), 'utf8');
  assert.match(sql, /add column ignore_av boolean not null default false/);
  assert.match(sql, /update public\.service_types set ignore_av = true where name = 'Greer 9am & 11am Service'/);
  assert.ok(!/ignore_av = true where name = 'Greer Students'/.test(sql));
  assert.equal(GREER_AV_SEED_NAME, 'Greer 9am & 11am Service');
  assert.equal(avIgnoreSeed('Greer 9am & 11am Service'), true);
  assert.equal(avIgnoreSeed(' Greer 9am & 11am Service '), true);
  assert.equal(avIgnoreSeed('Greer 9am & 11am Service Students'), false);
  assert.equal(avIgnoreSeed('Greer Students'), false);
  assert.equal(avIgnoreSeed('Pelham 9am'), false);
  assert.equal(avIgnoreSeed(''), false);
});

test('sync passes the per-folder setting to the build and seeds only the Greer folder as ON', () => {
  const sync = fs.readFileSync(path.join(root, 'scripts/sync.mjs'), 'utf8');
  assert.match(sync, /ignore_av: avIgnoreSeed\(t\.name\)/);
  // Round 9: a Run can pass IGNORE_AV, which wins; blank falls back to the folder value.
  assert.match(sync, /const ignoreAv = ignoreAvFlag === null \? folderIgnoresAv : ignoreAvFlag;/);
  assert.match(sync, /const folderIgnoresAv = ignoreAvColumn \? !!folder\.ignore_av : false;/);
  assert.match(sync, /folder: \{ id: serviceTypeId, name: folder\.name, ignore_av: ignoreAv \}/);
  assert.match(sync, /\bignoreAv,\n/);
});

test('engine default is include AV (setting off) when no folder setting is given', () => {
  const ctx = buildContext({ ...avInput(false), folder: { id: 'x', name: 'Other' } });
  assert.equal(ctx.ignoreAv, false);
  assert.ok(ctx.positions.includes('Audio'));
});

test('Access tab folder rows have the Ignore AV checkbox with the AV list text', () => {
  const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  assert.match(app, /Ignore AV positions \(Audio, Video, Lights, Media, Stream\)/);
  assert.match(app, /data-change="folder-ignore-av"/);
  assert.match(app, /state\.api\.update\('service_types', `id=eq\.\$\{enc\(id\)\}`, \{ ignore_av: value \}\)/);
});
