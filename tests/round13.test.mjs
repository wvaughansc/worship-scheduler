// Round 13: Greer AV positions "Director" and "Resource Download".
// They are AV positions for matching, the schedule view, Greer builds,
// conflicts and workload. Other campuses can still include them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AV_KEYWORDS, isAvPosition, filterAvPositions } from '../engine/av.js';
import { scheduleTableModel } from '../engine/schedule-view.js';
import { buildContext, buildProposal, checkSchedule } from '../engine/engine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Director and Resource Download match as AV, including case, spacing and long forms', () => {
  assert.ok(AV_KEYWORDS.includes('Director'), 'keyword list has Director');
  assert.ok(AV_KEYWORDS.includes('Resource Download'), 'keyword list has Resource Download');
  const avNames = [
    'Director',
    'director',
    'DIRECTOR',
    'Director ',
    'AV Director',
    '  av   director  ',
    'Resource Download',
    'resource download',
    'Resource  Download',
    'Resource-Download',
    'AV Resource Download',
    'Resource Download Team',
  ];
  for (const name of avNames) assert.equal(isAvPosition(name), true, `${name} is AV`);
  const normal = ['Worship Leader', 'Vocals', 'Keys', 'Drums', 'Bass Guitar', 'Strings', 'Host'];
  for (const name of normal) assert.equal(isAvPosition(name), false, `${name} is not AV`);
  assert.deepEqual(
    filterAvPositions(['Vocals', 'Director', 'Keys', 'Resource Download']),
    ['Vocals', 'Keys']
  );
});

function greerPlans() {
  return [
    {
      id: 'p1',
      date: '2026-02-01',
      title: 'February',
      times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:00:00Z' }],
      members: [
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
        { name: 'Dana Director', position: 'Director', status: 'confirmed' },
        { name: 'Rita Resource', position: 'Resource Download', status: 'confirmed' },
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
      ],
    },
    {
      id: 'prev',
      date: '2026-01-04',
      title: 'January',
      times: [{ startsAt: '2026-01-04T14:00:00Z', endsAt: '2026-01-04T15:00:00Z' }],
      members: [
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
        { name: 'Dana Director', position: 'Director', status: 'confirmed' },
        { name: 'Rita Resource', position: 'Resource Download', status: 'confirmed' },
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
      ],
    },
  ];
}

function greerInput(ignoreAv) {
  return {
    month: '2026-02',
    folder: { id: 'greer', name: 'Greer 9am & 11am Service', ignore_av: ignoreAv },
    ignoreAv,
    plans: greerPlans(),
    roster: [
      { name: 'Will Vaughan', personId: 'w', positions: ['Worship Leader'] },
      { name: 'Dana Director', personId: 'd', positions: ['Director'] },
      { name: 'Rita Resource', personId: 'r', positions: ['Resource Download'] },
      { name: 'Alex Audio', personId: 'a', positions: ['Audio'] },
    ],
    peopleData: {},
    rules: {
      schemaVersion: 2,
      positions: ['Worship Leader', 'Vocals', 'Director', 'Resource Download', 'Audio'],
      requiredPositions: ['Worship Leader', 'Director', 'Resource Download', 'Audio'],
      slotsPerPosition: { Vocals: 2 },
      defaults: { frequency: 'once_a_month', noBackToBack: true },
      people: {
        'Will Vaughan': { frequency: 'every_week', priority: true, exemptRest: true },
        'Dana Director': { frequency: 'no_limit' },
        'Rita Resource': { frequency: 'no_limit' },
        'Alex Audio': { frequency: 'no_limit' },
      },
      pairs: [],
      positionRules: [],
      replacements: [],
      preferences: [],
    },
  };
}

test('Show AV off hides Director and Resource Download rows in both table modes', () => {
  const plans = greerPlans();
  const pcoHidden = scheduleTableModel({
    mode: 'pco',
    plans,
    month: '2026-02',
    positionOrder: ['Worship Leader', 'Director', 'Resource Download', 'Vocals'],
    ignoreAv: true,
    showAv: false,
  });
  assert.equal(pcoHidden.hideAv, true);
  assert.ok(!pcoHidden.positions.includes('Director'));
  assert.ok(!pcoHidden.positions.includes('Resource Download'));
  assert.deepEqual(pcoHidden.positions, ['Worship Leader']);
  assert.ok(!pcoHidden.cells.p1.Director);
  assert.ok(!pcoHidden.cells.p1['Resource Download']);

  const rows = [{ key: 'p1', date: '2026-02-01', label: 'Sunday, February 1' }];
  const schedule = {
    p1: {
      'Worship Leader': ['Will Vaughan'],
      Director: ['Dana Director'],
      'Resource Download': ['Rita Resource'],
      Vocals: ['Will Vaughan'],
    },
  };
  const proposedHidden = scheduleTableModel({
    mode: 'proposed',
    rows,
    schedule,
    plans,
    month: '2026-02',
    positionOrder: ['Worship Leader', 'Director', 'Resource Download', 'Vocals'],
    allPositions: ['Worship Leader', 'Director', 'Resource Download', 'Vocals'],
    ignoreAv: true,
    showAv: false,
  });
  assert.deepEqual(proposedHidden.positions, ['Worship Leader', 'Vocals']);
  assert.ok(!proposedHidden.cells.p1.Director);
  assert.ok(!proposedHidden.cells.p1['Resource Download']);

  // Peek (Show AV on) shows them read-only from Planning Center.
  const peek = scheduleTableModel({
    mode: 'proposed',
    rows,
    schedule,
    plans,
    month: '2026-02',
    positionOrder: proposedHidden.positions,
    allPositions: ['Worship Leader', 'Director', 'Resource Download', 'Vocals'],
    ignoreAv: true,
    showAv: true,
  });
  assert.ok(peek.positions.includes('Director'));
  assert.ok(peek.positions.includes('Resource Download'));
  assert.ok(peek.readOnlyPositions.includes('Director'));
  assert.ok(peek.readOnlyPositions.includes('Resource Download'));
  assert.deepEqual(peek.cells.p1.Director.map((p) => p.name), ['Dana Director']);
  assert.deepEqual(peek.cells.p1['Resource Download'].map((p) => p.name), ['Rita Resource']);
});

test('a Greer build leaves Director and Resource Download out of positions, plans, conflicts and workload', () => {
  const on = buildContext(greerInput(true));
  assert.equal(on.ignoreAv, true);
  assert.ok(!on.positions.includes('Director'));
  assert.ok(!on.positions.includes('Resource Download'));
  assert.ok(!on.requiredPositions.includes('Director'));
  assert.ok(!on.requiredPositions.includes('Resource Download'));
  assert.equal(on.prevWorkload['Dana Director'], 0, 'Director workload from last month is ignored');
  assert.equal(on.prevWorkload['Rita Resource'], 0, 'Resource Download workload from last month is ignored');
  assert.ok(!(on.existing.p1 || []).some((m) => m.position === 'Director'));
  assert.ok(!(on.existing.p1 || []).some((m) => m.position === 'Resource Download'));

  const out = buildProposal(greerInput(true));
  assert.ok(!out.positions.includes('Director'));
  assert.ok(!out.positions.includes('Resource Download'));
  for (const slots of Object.values(out.schedule)) {
    assert.ok(!('Director' in slots), 'no Director row in the proposal');
    assert.ok(!('Resource Download' in slots), 'no Resource Download row in the proposal');
  }

  // Hand-edited rows for these positions are ignored in checks and workload.
  const schedule = {
    p1: {
      'Worship Leader': ['Will Vaughan'],
      Vocals: ['Dana Director'],
      Director: ['Dana Director'],
      'Resource Download': ['Rita Resource'],
      Audio: ['Alex Audio'],
    },
  };
  const checked = checkSchedule(schedule, on);
  assert.ok(!checked.violations.some((v) => /Director is unfilled|Resource Download is unfilled/i.test(v.message)));
  assert.ok(!checked.violations.some((v) => /assigned 2 times/i.test(v.message)), 'no conflict from an ignored AV row');
  const dana = checked.workload.find((w) => w.person === 'Dana Director');
  assert.equal(dana.proposed, 1, 'only the Vocals slot counts');
  assert.equal(dana.positions, 'Vocals');
  const rita = checked.workload.find((w) => w.person === 'Rita Resource');
  assert.equal(rita.proposed, 0);
  assert.equal(rita.positions, '—');
});

test('other folders can still include Director and Resource Download when AV is not ignored', () => {
  const off = buildContext(greerInput(false));
  assert.equal(off.ignoreAv, false);
  assert.ok(off.positions.includes('Director'));
  assert.ok(off.positions.includes('Resource Download'));
  assert.ok(off.requiredPositions.includes('Director'));
  assert.ok(off.requiredPositions.includes('Resource Download'));
  assert.equal(off.prevWorkload['Dana Director'], 1);
  assert.equal(off.prevWorkload['Rita Resource'], 1);
  assert.ok((off.existing.p1 || []).some((m) => m.position === 'Director'));
  assert.ok((off.existing.p1 || []).some((m) => m.position === 'Resource Download'));
  const out = buildProposal(greerInput(false));
  assert.ok(out.positions.includes('Director'));
  assert.ok(out.positions.includes('Resource Download'));

  const schedule = {
    p1: {
      'Worship Leader': ['Will Vaughan'],
      Vocals: ['Dana Director'],
      Director: ['Dana Director'],
      'Resource Download': ['Rita Resource'],
      Audio: ['Alex Audio'],
    },
  };
  const checked = checkSchedule(schedule, off);
  assert.ok(checked.violations.some((v) => /assigned 2 times/i.test(v.message)));
  assert.equal(checked.workload.find((w) => w.person === 'Dana Director').proposed, 2);
  assert.equal(checked.workload.find((w) => w.person === 'Rita Resource').proposed, 1);
});

test('the page sends the Show AV state to the table model and docs list both positions as AV', () => {
  const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  assert.match(app, /ignoreAv: !!\(state\.folder && state\.folder\.ignore_av\)/);
  assert.match(app, /showAv: !!state\.showAv/);
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /engine\/av\.js[^\n]*Director, Resource Download/, 'README AV list has both positions');
  assert.match(readme, /engine\/av\.js[^\n]*Director, Resource Download/, 'fallback AV names list both positions');
  assert.match(readme, /Position categories[\s\S]*Director, Resource Download/, 'category docs mention both positions');
  assert.ok(!/Normal positions[^.]*\bDirector\b/.test(readme), 'Director is no longer listed as normal');
  assert.ok(!/Normal positions[^.]*Resource Download/.test(readme), 'Resource Download is no longer listed as normal');
});
