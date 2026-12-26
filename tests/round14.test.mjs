// Round 14: editable position categories (AV, Band, Other) per folder.
// Auto guesses come from real Planning Center teams then clear names, saved
// categories win, and the categories drive the AV view filter, Greer builds,
// conflicts and workload. Other campuses keep their own list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  POSITION_CATEGORIES,
  categoryForPosition,
  isAvCategory,
  isBandCategory,
  effectivePositionCategories,
  normalizeCategoryMap,
  normalizePositionTeams,
  positionCatalog,
  positionsFromPlans,
  guessPositionCategory,
  filterByCategory,
} from '../engine/categories.js';
import { scheduleTableModel } from '../engine/schedule-view.js';
import { buildContext, buildProposal, checkSchedule, hydrateContext } from '../engine/engine.js';
import { PcoClient } from '../scripts/pco.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// Team data as returned by Planning Center for the Greer Adult Worship folder
// (service type 1620967): /teams and /team_positions with team relationships.
const GREER_TEAMS = {
  Audio: ['Audio/Visual', 'Audio/Visual 2'],
  Slides: ['Audio/Visual', 'Audio/Visual 2'],
  'Audio (Shadow)': ['Audio/Visual'],
  'Slides (Shadow)': ['Audio/Visual'],
  Director: ['Audio/Visual', 'Audio/Visual 2'],
  Lights: ['Audio/Visual', 'Audio/Visual 2'],
  'Resource Download': ['Audio/Visual', 'Audio/Visual 2'],
  Drums: ['Band'],
  'Bass Guitar': ['Band'],
  'Acoustic Guitar': ['Band'],
  'Electric Guitar': ['Band'],
  Keys: ['Band'],
  Strings: ['Band'],
  Percussion: ['Band'],
  'Bass (Shadow)': ['Band'],
  'Drums (Shadow)': ['Band'],
  'Electric (Shadow)': ['Band'],
  'Keys (Shadow)': ['Band'],
  Vocals: ['Vocals'],
  'Worship Leader': ['Vocals'],
  'Vocals (Shadow)': ['Vocals'],
  Host: ['Weekend Personnel'],
  Response: ['Response'],
};

const GREER_POSITIONS = [
  'Audio', 'Audio (Shadow)', 'Bass Guitar', 'Director', 'Drums', 'Electric Guitar',
  'Host', 'Keys', 'Lights', 'Resource Download', 'Slides', 'Slides (Shadow)',
  'Strings', 'Vocals', 'Worship Leader',
];

// Spartanburg (service type 1657167) has different teams and roles.
const SPARTANBURG_TEAMS = {
  Audio: ['Audio/Visual 1'],
  'Audio Shadow': ['Audio/Visual 1'],
  Slides: ['Audio/Visual 1'],
  'Slides Shadow': ['Audio/Visual 1'],
  Director: ['Audio/Visual 2'],
  'Director Shadow': ['Audio/Visual 2'],
  'Resource Download': ['Audio/Visual 2'],
  'Acoustic Guitar': ['Band'],
  'Bass Guitar': ['Band'],
  Drums: ['Band'],
  'Electric Guitar': ['Band'],
  Keys: ['Band'],
  Strings: ['Band'],
  Vocals: ['Band Lead & Vocals'],
  'Vocals/Acoustic': ['Band Lead & Vocals'],
  'Vocals/Keys': ['Band Lead & Vocals'],
  Host: ['Weekend Personnel'],
  'Sign Language Interpreter': ['Weekend Personnel'],
};

const SPARTANBURG_POSITIONS = Object.keys(SPARTANBURG_TEAMS);

// ---------- 1. Storage and docs ----------

test('position categories are stored per folder in Supabase with editor write access', () => {
  const sql = read('sql/schema.sql');
  assert.match(sql, /alter table public\.service_types add column if not exists position_teams jsonb not null default '\{\}'::jsonb;/);
  assert.match(sql, /create table if not exists public\.position_categories \(/);
  assert.match(sql, /folder_id text primary key references public\.service_types\(id\) on delete cascade/);
  assert.match(sql, /categories jsonb not null default '\{\}'::jsonb/);
  assert.match(sql, /alter table public\.position_categories enable row level security/);
  assert.match(sql, /create policy "position_categories view allowed folders" on public\.position_categories/);
  assert.match(sql, /create policy "position_categories editor insert" on public\.position_categories/);
  assert.match(sql, /create policy "position_categories editor update" on public\.position_categories/);
  assert.match(sql, /for insert to authenticated with check \(public\.can_edit_folder\(folder_id\)\)/);
  assert.match(sql, /for update to authenticated using \(public\.can_edit_folder\(folder_id\)\)/);
  assert.match(sql, /grant select, insert, update, delete on public\.position_categories to service_role/);
  assert.match(sql, /public\.position_categories, public\.schedules/);

  const app = read('js/app.js');
  assert.match(app, /state\.api\.upsert\(\s*'position_categories'/);
  assert.match(app, /state\.api\.select\('position_categories'/);
});

// ---------- 2. Auto guesses from Planning Center teams then names ----------

test('auto guesses use real Planning Center teams first: Greer Band and Vocals are Band, Audio/Visual is AV', () => {
  const info = effectivePositionCategories({ positions: GREER_POSITIONS, positionTeams: GREER_TEAMS });
  const c = info.categories;
  for (const pos of ['Audio', 'Audio (Shadow)', 'Director', 'Lights', 'Resource Download', 'Slides', 'Slides (Shadow)']) {
    assert.equal(c[pos], 'av', `${pos} is AV from its Audio/Visual team`);
  }
  for (const pos of ['Drums', 'Bass Guitar', 'Acoustic Guitar', 'Electric Guitar', 'Keys', 'Strings', 'Percussion', 'Vocals', 'Worship Leader', 'Bass (Shadow)', 'Vocals (Shadow)']) {
    assert.equal(c[pos], 'band', `${pos} is Band from its Band or Vocals team`);
  }
  assert.equal(c.Host, 'other', 'Host is on Weekend Personnel, so it is Other until edited');
  assert.equal(c.Response, 'other');
  assert.equal(info.guesses.Drums.source, 'team');
  assert.equal(info.guesses.Director.source, 'team');
  assert.ok(info.positions.includes('Percussion'), 'team positions are in the category list');
  assert.ok(info.positions.includes('Response'));

  // Spartanburg gets its own list from its own teams.
  const sp = effectivePositionCategories({ positions: SPARTANBURG_POSITIONS, positionTeams: SPARTANBURG_TEAMS });
  assert.equal(sp.categories.Audio, 'av');
  assert.equal(sp.categories.Director, 'av');
  assert.equal(sp.categories['Resource Download'], 'av');
  assert.equal(sp.categories.Vocals, 'band', 'Band Lead & Vocals is a band team');
  assert.equal(sp.categories['Vocals/Acoustic'], 'band');
  assert.equal(sp.categories['Sign Language Interpreter'], 'other');
  assert.equal(sp.categories.Host, 'other');
});

test('fallback name guesses use the AV list and clear band names; unknown positions stay Other and visible', () => {
  const positions = [
    'Audio', 'Director', 'Resource Download', 'AV Director',
    'Worship Leader', 'Vocals', 'Acoustic Guitar', 'Electric Guitar', 'Keys',
    'Drums', 'Bass Guitar', 'Strings', 'Percussion',
    'Host', 'Coffee Bar', 'Sign Language Interpreter', 'Brand New Role',
  ];
  const info = effectivePositionCategories({ positions });
  const c = info.categories;
  assert.equal(c.Audio, 'av');
  assert.equal(c.Director, 'av');
  assert.equal(c['Resource Download'], 'av');
  assert.equal(c['AV Director'], 'av');
  for (const pos of ['Worship Leader', 'Vocals', 'Acoustic Guitar', 'Electric Guitar', 'Keys', 'Drums', 'Bass Guitar', 'Strings', 'Percussion']) {
    assert.equal(c[pos], 'band', `${pos} is guessed Band by name`);
  }
  assert.equal(c.Host, 'other', 'Host stays Other until the leader chooses');
  assert.equal(c['Sign Language Interpreter'], 'other');
  assert.equal(c['Coffee Bar'], 'other');
  assert.equal(c['Brand New Role'], 'other', 'a new PCO position is Other, not hidden');
  assert.ok(info.positions.includes('Brand New Role'));
  assert.equal(info.guesses['Brand New Role'].source, 'default');

  assert.equal(guessPositionCategory('Director', ['Band', 'Audio/Visual']), 'av', 'AV wins when teams conflict');
  assert.equal(guessPositionCategory('Host', ['Weekend Personnel']), 'other');
  assert.equal(categoryForPosition('Anything New', c), 'other');
  assert.equal(isAvCategory('Director', { Director: 'band' }), false);
  assert.equal(isBandCategory('Director', { Director: 'band' }), true);
  assert.equal(filterByCategory(['Audio', 'Drums', 'Host'], { Audio: 'av', Drums: 'band', Host: 'other' }, 'band').join(','), 'Drums');
});

test('saved categories win over guesses, bad values are ignored, and new positions are added', () => {
  const saved = {
    Director: 'band',
    Host: 'av',
    Vocals: 'other',
    Audio: 'not-a-category',
    'Old Removed Position': 'av',
  };
  const info = effectivePositionCategories({
    positions: ['Audio', 'Director', 'Host', 'Vocals', 'Drums', 'New PCO Position'],
    positionTeams: GREER_TEAMS,
    saved,
  });
  assert.equal(info.categories.Director, 'band', 'saved category overrides the AV guess');
  assert.equal(info.categories.Host, 'av', 'saved category overrides Other');
  assert.equal(info.categories.Vocals, 'other');
  assert.equal(info.categories.Audio, 'av', 'bad saved value falls back to the auto guess');
  assert.equal(info.categories.Drums, 'band', 'missing position gets the team guess');
  assert.equal(info.categories['New PCO Position'], 'other');
  assert.equal(info.guesses.Director.source, 'saved');
  assert.ok(!('Old Removed Position' in info.categories));
  assert.deepEqual(normalizeCategoryMap({ A: 'AV', B: 'Band', C: 'Other', D: 'x', '  ': 'av' }), { A: 'av', B: 'band', C: 'other' });
  assert.deepEqual(normalizePositionTeams({ Audio: 'Audio/Visual', Drums: ['Band', 'Band'] }), { Audio: ['Audio/Visual'], Drums: ['Band'] });
  assert.deepEqual(POSITION_CATEGORIES.map((c) => c.value), ['av', 'band', 'other']);
  assert.deepEqual(positionsFromPlans([{ members: [{ position: 'Drums' }, { position: ' Host ' }, { position: 'Drums' }] }]), ['Drums', 'Host']);
  assert.deepEqual(positionCatalog({ positions: ['Drums'], planPositions: ['Host'], positionTeams: { Drums: ['Band'], Vocals: ['Vocals'] }, saved: { Custom: 'other' } }), ['Drums', 'Host', 'Vocals']);
});

test('pco client reads position team names from teams and team_positions', async () => {
  const oldFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/service_types/1620967/teams')) {
      return new Response(JSON.stringify({
        data: [
          { id: 't1', attributes: { name: 'Audio/Visual' } },
          { id: 't2', attributes: { name: 'Band' } },
          { id: 't3', attributes: { name: 'Vocals' } },
          { id: 't4', attributes: { name: 'Audio/Visual 2' } },
          { id: 't5', attributes: { name: 'Weekend Personnel' } },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('/service_types/1620967/team_positions')) {
      return new Response(JSON.stringify({
        data: [
          { id: 'p1', attributes: { name: 'Audio' }, relationships: { team: { data: { id: 't1' } } } },
          { id: 'p2', attributes: { name: 'Drums' }, relationships: { team: { data: { id: 't2' } } } },
          { id: 'p3', attributes: { name: 'Vocals' }, relationships: { team: { data: { id: 't3' } } } },
          { id: 'p4', attributes: { name: 'Director' }, relationships: { team: { data: { id: 't1' } } } },
          { id: 'p5', attributes: { name: 'Director' }, relationships: { team: { data: { id: 't4' } } } },
          { id: 'p6', attributes: { name: 'Host' }, relationships: { team: { data: { id: 't5' } } } },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const pco = new PcoClient({ id: 'id', secret: 'secret', base: 'https://pco.test/services/v2' });
    const out = await pco.positionTeams('1620967');
    assert.deepEqual(out, {
      Audio: ['Audio/Visual'],
      Drums: ['Band'],
      Vocals: ['Vocals'],
      Director: ['Audio/Visual', 'Audio/Visual 2'],
      Host: ['Weekend Personnel'],
    });
    assert.ok(calls.some((u) => u.includes('/service_types/1620967/teams')));
    assert.ok(calls.some((u) => u.includes('/service_types/1620967/team_positions')));
  } finally {
    globalThis.fetch = oldFetch;
  }
});

// ---------- 3. Schedule view follows the folder's categories ----------

function viewPlans() {
  return [
    {
      id: 'p1',
      date: '2027-03-07',
      title: 'March 7',
      times: [{ startsAt: '2027-03-07T14:00:00Z', endsAt: '2027-03-07T15:00:00Z' }],
      members: [
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
        { name: 'Dana Director', position: 'Director', status: 'confirmed' },
        { name: 'Rita Resource', position: 'Resource Download', status: 'confirmed' },
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
        { name: 'Hannah Williams', position: 'Vocals', status: 'confirmed' },
        { name: 'Todd Singletary', position: 'Host', status: 'confirmed' },
        { name: 'Sam Interpreter', position: 'Sign Language Interpreter', status: 'confirmed' },
      ],
    },
  ];
}

test('Show AV off hides AV-category rows, including edited categories and a campus with its own list', () => {
  const plans = viewPlans();
  const spartanburgCats = effectivePositionCategories({
    positions: SPARTANBURG_POSITIONS,
    positionTeams: SPARTANBURG_TEAMS,
    saved: { Vocals: 'band', Host: 'other' },
  }).categories;
  assert.equal(spartanburgCats.Audio, 'av');
  assert.equal(spartanburgCats.Director, 'av');
  assert.equal(spartanburgCats['Sign Language Interpreter'], 'other');
  assert.equal(spartanburgCats.Vocals, 'band');

  const positionOrder = ['Worship Leader', 'Director', 'Resource Download', 'Audio', 'Vocals', 'Host', 'Sign Language Interpreter'];
  const hidden = scheduleTableModel({
    mode: 'pco',
    plans,
    month: '2027-03',
    positionOrder,
    ignoreAv: true,
    showAv: false,
    positionCategories: spartanburgCats,
  });
  assert.equal(hidden.hideAv, true);
  assert.ok(!hidden.positions.includes('Director'), 'Director is AV from Audio/Visual 2');
  assert.ok(!hidden.positions.includes('Resource Download'));
  assert.ok(!hidden.positions.includes('Audio'));
  assert.ok(hidden.positions.includes('Worship Leader'));
  assert.ok(hidden.positions.includes('Vocals'));
  assert.ok(hidden.positions.includes('Host'));
  assert.ok(hidden.positions.includes('Sign Language Interpreter'), 'Other stays visible');
  assert.ok(!hidden.cells.p1.Director);
  assert.ok(!hidden.cells.p1.Audio);

  // Changing Vocals to AV and Director to Other changes the view with no rebuild.
  const customCats = { ...spartanburgCats, Vocals: 'av', Director: 'other', Host: 'band' };
  const customHidden = scheduleTableModel({
    mode: 'pco',
    plans,
    month: '2027-03',
    positionOrder,
    ignoreAv: true,
    showAv: false,
    positionCategories: customCats,
  });
  assert.ok(!customHidden.positions.includes('Vocals'), 'edited to AV, so hidden');
  assert.ok(customHidden.positions.includes('Director'), 'edited to Other, so shown');
  assert.ok(customHidden.positions.includes('Host'), 'Band stays shown');
  assert.ok(!customHidden.positions.includes('Audio'));

  // Show AV on (peek) shows every row, and another campus that does not ignore
  // AV keeps including AV positions.
  const peek = scheduleTableModel({
    mode: 'pco',
    plans,
    month: '2027-03',
    positionOrder,
    ignoreAv: true,
    showAv: true,
    positionCategories: customCats,
  });
  assert.ok(peek.positions.includes('Vocals'));
  assert.ok(peek.positions.includes('Audio'));
  const otherCampus = scheduleTableModel({
    mode: 'pco',
    plans,
    month: '2027-03',
    positionOrder,
    ignoreAv: false,
    showAv: true,
    positionCategories: spartanburgCats,
  });
  assert.ok(otherCampus.positions.includes('Audio'), 'other campuses keep including AV unless their setting says otherwise');
  assert.ok(otherCampus.positions.includes('Director'));

  // Proposed table hides AV rows and shows them read-only when peeking.
  const rows = [{ key: 'p1', date: '2027-03-07', label: 'Sunday, March 7' }];
  const schedule = {
    p1: {
      'Worship Leader': ['Will Vaughan'],
      Director: ['Dana Director'],
      Audio: ['Alex Audio'],
      Vocals: ['Hannah Williams'],
      Host: ['Todd Singletary'],
    },
  };
  const proposedHidden = scheduleTableModel({
    mode: 'proposed',
    rows,
    schedule,
    plans,
    month: '2027-03',
    positionOrder: ['Worship Leader', 'Director', 'Audio', 'Vocals', 'Host'],
    allPositions: positionOrder,
    ignoreAv: true,
    showAv: false,
    positionCategories: customCats,
  });
  assert.deepEqual(proposedHidden.positions, ['Worship Leader', 'Director', 'Host']);
  assert.ok(!proposedHidden.cells.p1.Vocals);
  assert.ok(!proposedHidden.cells.p1.Audio);

  const proposedPeek = scheduleTableModel({
    mode: 'proposed',
    rows,
    schedule,
    plans,
    month: '2027-03',
    positionOrder: proposedHidden.positions,
    allPositions: positionOrder,
    ignoreAv: true,
    showAv: true,
    positionCategories: customCats,
  });
  assert.ok(proposedPeek.positions.includes('Audio'));
  assert.ok(proposedPeek.positions.includes('Vocals'));
  assert.ok(proposedPeek.readOnlyPositions.includes('Audio'));
  assert.ok(proposedPeek.readOnlyPositions.includes('Vocals'));
  assert.ok(!proposedPeek.readOnlyPositions.includes('Director'));
});

// ---------- 4. Greer build, conflicts and workload follow the categories ----------

function enginePlans() {
  return [
    {
      id: 'p1',
      date: '2026-02-01',
      title: 'February',
      times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:00:00Z' }],
      members: [
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
        { name: 'Hannah Williams', position: 'Vocals', status: 'confirmed' },
        { name: 'Chris Davis', position: 'Drums', status: 'confirmed' },
        { name: 'Todd Singletary', position: 'Host', status: 'confirmed' },
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
        { name: 'Dana Director', position: 'Director', status: 'confirmed' },
        { name: 'Rita Resource', position: 'Resource Download', status: 'confirmed' },
      ],
    },
    {
      id: 'prev',
      date: '2026-01-04',
      title: 'January',
      times: [{ startsAt: '2026-01-04T14:00:00Z', endsAt: '2026-01-04T15:00:00Z' }],
      members: [
        { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
        { name: 'Hannah Williams', position: 'Vocals', status: 'confirmed' },
        { name: 'Chris Davis', position: 'Drums', status: 'confirmed' },
        { name: 'Todd Singletary', position: 'Host', status: 'confirmed' },
        { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
        { name: 'Dana Director', position: 'Director', status: 'confirmed' },
        { name: 'Rita Resource', position: 'Resource Download', status: 'confirmed' },
      ],
    },
  ];
}

function engineInput(ignoreAv, positionCategories, folderName = 'Greer 9am & 11am Service') {
  return {
    month: '2026-02',
    folder: { id: 'greer', name: folderName, ignore_av: ignoreAv },
    ignoreAv,
    positionCategories,
    plans: enginePlans(),
    roster: [
      { name: 'Will Vaughan', personId: 'w', positions: ['Worship Leader'] },
      { name: 'Hannah Williams', personId: 'h', positions: ['Vocals'] },
      { name: 'Chris Davis', personId: 'c', positions: ['Drums'] },
      { name: 'Todd Singletary', personId: 't', positions: ['Host'] },
      { name: 'Alex Audio', personId: 'a', positions: ['Audio'] },
      { name: 'Dana Director', personId: 'd', positions: ['Director'] },
      { name: 'Rita Resource', personId: 'r', positions: ['Resource Download'] },
    ],
    peopleData: {},
    rules: {
      schemaVersion: 2,
      positions: ['Worship Leader', 'Vocals', 'Drums', 'Host', 'Audio', 'Director', 'Resource Download'],
      requiredPositions: ['Worship Leader', 'Vocals', 'Drums', 'Host', 'Audio', 'Director', 'Resource Download'],
      slotsPerPosition: { Vocals: 2 },
      defaults: { frequency: 'once_a_month', noBackToBack: true },
      people: {
        'Will Vaughan': { frequency: 'every_week', priority: true, exemptRest: true },
        'Hannah Williams': { frequency: 'no_limit' },
        'Chris Davis': { frequency: 'no_limit' },
        'Todd Singletary': { frequency: 'every_week', exemptRest: true },
        'Alex Audio': { frequency: 'no_limit' },
        'Dana Director': { frequency: 'no_limit' },
        'Rita Resource': { frequency: 'no_limit' },
      },
      pairs: [],
      positionRules: [],
      replacements: [],
      preferences: [],
    },
  };
}

const GREER_CATS = effectivePositionCategories({ positions: GREER_POSITIONS, positionTeams: GREER_TEAMS }).categories;

test('Greer build omits AV-category positions and ignores them in conflicts and workload', () => {
  const on = buildContext(engineInput(true, GREER_CATS));
  assert.equal(on.ignoreAv, true);
  assert.deepEqual(on.positions, ['Worship Leader', 'Vocals', 'Drums', 'Host']);
  assert.deepEqual(on.requiredPositions, ['Worship Leader', 'Vocals', 'Drums', 'Host']);
  assert.deepEqual(on.bandPositions, ['Worship Leader', 'Vocals', 'Drums'], 'Band category drives the band list; Host is Other');
  assert.equal(on.prevWorkload['Alex Audio'], 0);
  assert.equal(on.prevWorkload['Dana Director'], 0);
  assert.equal(on.prevWorkload['Rita Resource'], 0);
  assert.equal(on.prevWorkload['Hannah Williams'], 1, 'band workload still counts');
  assert.ok(!(on.existing.p1 || []).some((m) => m.position === 'Audio'));
  assert.ok(!(on.existing.p1 || []).some((m) => m.position === 'Director'));
  assert.ok(!(on.existing.p1 || []).some((m) => m.position === 'Resource Download'));
  assert.ok((on.existing.p1 || []).some((m) => m.position === 'Vocals'));

  const out = buildProposal(engineInput(true, GREER_CATS));
  assert.deepEqual(out.positions, ['Worship Leader', 'Vocals', 'Drums', 'Host']);
  for (const slots of Object.values(out.schedule)) {
    for (const av of ['Audio', 'Director', 'Resource Download']) {
      assert.ok(!(av in slots), `${av} is not in the Greer proposal`);
    }
  }
  assert.ok(out.positions.includes('Host'), 'Other position Host stays in the proposal');

  // A hand-edited AV row is ignored in checks and workload.
  const schedule = {
    p1: {
      'Worship Leader': ['Will Vaughan'],
      Vocals: ['Hannah Williams'],
      Drums: ['Chris Davis'],
      Host: ['Todd Singletary'],
      Audio: ['Chris Davis'],
      Director: ['Chris Davis'],
      'Resource Download': ['Chris Davis'],
    },
  };
  const checked = checkSchedule(schedule, on);
  assert.ok(!checked.violations.some((v) => /assigned 2 times/i.test(v.message)), 'AV rows do not create a double assignment');
  assert.ok(!checked.violations.some((v) => /Director is unfilled|Audio is unfilled|Resource Download is unfilled/i.test(v.message)));
  const chris = checked.workload.find((w) => w.person === 'Chris Davis');
  assert.equal(chris.proposed, 1);
  assert.equal(chris.positions, 'Drums');
  assert.equal(checked.workload.find((w) => w.person === 'Alex Audio').proposed, 0);
  assert.equal(checked.workload.find((w) => w.person === 'Dana Director').proposed, 0);
});

test('editing a Greer category changes the build, conflicts and workload; non-ignoring campuses still include AV', () => {
  const edited = { ...GREER_CATS, Director: 'band', Host: 'av', Audio: 'other' };
  const on = buildContext(engineInput(true, edited));
  assert.deepEqual(on.positions, ['Worship Leader', 'Vocals', 'Drums', 'Audio', 'Director']);
  assert.ok(!on.positions.includes('Host'), 'Host edited to AV is left out');
  assert.deepEqual(on.bandPositions, ['Worship Leader', 'Vocals', 'Drums', 'Director']);
  assert.equal(on.prevWorkload['Dana Director'], 1, 'Director edited to Band now counts');
  assert.equal(on.prevWorkload['Todd Singletary'], 0, 'Host edited to AV is ignored');
  assert.equal(on.prevWorkload['Alex Audio'], 1, 'Audio edited to Other counts');
  const out = buildProposal(engineInput(true, edited));
  assert.ok(out.positions.includes('Director'));
  assert.ok(out.positions.includes('Audio'));
  assert.ok(!out.positions.includes('Host'));

  const schedule = {
    p1: {
      'Worship Leader': ['Will Vaughan'],
      Vocals: ['Hannah Williams'],
      Drums: ['Chris Davis'],
      Director: ['Dana Director'],
      Audio: ['Alex Audio'],
      Host: ['Todd Singletary'],
    },
  };
  const checked = checkSchedule(schedule, on);
  assert.equal(checked.workload.find((w) => w.person === 'Dana Director').proposed, 1);
  assert.equal(checked.workload.find((w) => w.person === 'Alex Audio').proposed, 1);
  assert.equal(checked.workload.find((w) => w.person === 'Todd Singletary').proposed, 0);

  // Hydrate (live re-check after dropdown edits) uses the same categories.
  const live = hydrateContext(buildProposal(engineInput(false, edited)), engineInput(false, edited).rules, {
    ignoreAv: true,
    positionCategories: edited,
  });
  assert.deepEqual(live.positions, ['Worship Leader', 'Vocals', 'Drums', 'Audio', 'Director']);
  assert.equal(live.prevWorkload['Todd Singletary'], 0);

  // A campus that does not ignore AV keeps including its AV-category positions.
  const keepAv = buildContext(engineInput(false, GREER_CATS, 'Sunday Services | 8:45am and 10:30am'));
  assert.equal(keepAv.ignoreAv, false);
  assert.ok(keepAv.positions.includes('Audio'));
  assert.ok(keepAv.positions.includes('Director'));
  assert.ok(keepAv.positions.includes('Resource Download'));
  assert.equal(keepAv.prevWorkload['Dana Director'], 1);
  assert.equal(keepAv.prevWorkload['Alex Audio'], 1);
});

test('a campus with different categories uses its own AV and Band list in build, conflicts and workload', () => {
  const spPart = effectivePositionCategories({
    positions: SPARTANBURG_POSITIONS,
    positionTeams: SPARTANBURG_TEAMS,
    saved: { Vocals: 'av', Host: 'band', 'Sign Language Interpreter': 'av' },
  }).categories;
  assert.equal(spPart.Audio, 'av');
  assert.equal(spPart.Director, 'av');
  assert.equal(spPart.Vocals, 'av', 'campuses can mark a band-name position as AV');
  assert.equal(spPart.Host, 'band', 'campuses can mark Host as Band');
  assert.equal(spPart['Sign Language Interpreter'], 'av');
  assert.equal(spPart.Drums, 'band');

  const input = {
    ...engineInput(true, spPart, 'Sunday Services | 8:45am and 10:30am'),
    folder: { id: 'sp', name: 'Sunday Services | 8:45am and 10:30am', ignore_av: true },
  };
  // Use Spartanburg plans: Director and Audio are on the AV team there.
  const ctx = buildContext({
    ...input,
    plans: enginePlans().map((p) => ({
      ...p,
      members: p.members.map((m) => ({ ...m, position: m.position === 'Worship Leader' ? 'Host' : m.position })),
    })),
    roster: [
      { name: 'Will Vaughan', personId: 'w', positions: ['Host'] },
      { name: 'Hannah Williams', personId: 'h', positions: ['Vocals'] },
      { name: 'Chris Davis', personId: 'c', positions: ['Drums'] },
      { name: 'Todd Singletary', personId: 't', positions: ['Host'] },
      { name: 'Alex Audio', personId: 'a', positions: ['Audio'] },
      { name: 'Dana Director', personId: 'd', positions: ['Director'] },
      { name: 'Rita Resource', personId: 'r', positions: ['Resource Download'] },
    ],
    rules: {
      ...input.rules,
      positions: ['Host', 'Vocals', 'Drums', 'Audio', 'Director', 'Resource Download'],
      requiredPositions: ['Host', 'Drums', 'Audio', 'Director'],
      people: {
        ...input.rules.people,
        'Hannah Williams': { frequency: 'no_limit' },
      },
    },
  });
  assert.deepEqual(ctx.positions, ['Host', 'Drums'], 'Vocals, Audio, Director and Resource Download are AV for this campus; Host is Band');
  assert.deepEqual(ctx.bandPositions, ['Host', 'Drums']);
  assert.equal(ctx.prevWorkload['Hannah Williams'], 0, 'Vocals marked AV is ignored');
  assert.equal(ctx.prevWorkload['Alex Audio'], 0);
  assert.equal(ctx.prevWorkload['Dana Director'], 0);
  assert.equal(ctx.prevWorkload['Rita Resource'], 0);
  assert.equal(ctx.prevWorkload['Chris Davis'], 1, 'Drums Band counts');

  const checked = checkSchedule({ p1: { Host: ['Will Vaughan'], Drums: ['Chris Davis'], Vocals: ['Hannah Williams'], Audio: ['Alex Audio'], Director: ['Dana Director'] } }, ctx);
  assert.ok(!checked.violations.some((v) => /Vocals is unfilled|Audio is unfilled|Director is unfilled|Resource Download is unfilled/i.test(v.message)));
  assert.equal(checked.workload.find((w) => w.person === 'Hannah Williams').proposed, 0);
  assert.equal(checked.workload.find((w) => w.person === 'Chris Davis').proposed, 1);
});

// ---------- 5. Page, sync, built by the workflow, docs ----------

test('the Rules page shows Position categories, saves per folder and feeds the Schedule view', () => {
  const app = read('js/app.js');
  assert.match(app, /<h2>Position categories<\/h2>/);
  assert.match(app, /data-change="position-category"/);
  assert.match(app, /data-action="save-categories"/);
  assert.match(app, /id="catEffectNote"/);
  assert.match(app, /id="catsDirty"/);
  assert.match(app, /New Planning Center positions appear here on the next load as Other/);
  assert.match(app, /async function saveCategories\(\)/);
  assert.match(app, /state\.positionCategories = clone\(saved\);/);
  assert.match(app, /toast\('Position categories saved\. The Schedule tab now uses them\.'\)/);
  assert.match(app, /positionCategories: state\.positionCategories \|\| \{\}/);
  assert.match(app, /positionCategories: state\.positionCategories \}\)/);
  assert.match(app, /\.\.\.\(\(rv && rv\.positionCatalog\) \|\| \[\]\)/);
  assert.match(app, /positionsFromPlans\(planRows\[0\]\.plans\)/);
  const css = read('assets/app.css');
  assert.match(css, /\.cat-row\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /@media \(max-width: 720px\)[\s\S]*\.cat-pick select\s*\{[^}]*width:\s*100%/);
});

test('sync stores Planning Center teams and position categories, preserves saved edits, and passes them to the build', () => {
  const pco = read('scripts/pco.mjs');
  assert.match(pco, /async positionTeams\(serviceTypeId\)/);
  assert.match(pco, /\/service_types\/\$\{serviceTypeId\}\/teams/);
  assert.match(pco, /\/service_types\/\$\{serviceTypeId\}\/team_positions/);
  assert.match(pco, /relationships[\s\S]*team/);
  const sync = read('scripts/sync.mjs');
  assert.match(sync, /import \{\s*effectivePositionCategories,\s*normalizeCategoryMap,\s*positionsFromPlans,\s*\} from '\.\.\/engine\/categories\.js';/);
  assert.ok(!/const positionsFromPlans = new Map/.test(sync), 'sync does not shadow the imported positionsFromPlans helper');
  assert.match(sync, /await pco\.positionTeams\(serviceTypeId\)/);
  assert.match(sync, /position_teams: positionTeams/);
  assert.match(sync, /'position_categories'/);
  assert.match(sync, /effectivePositionCategories\(\{/);
  assert.match(sync, /saved: savedCategories/);
  assert.match(sync, /positionCategories: categories,/);
  assert.match(sync, /service_types\.position_teams column is missing/);
  assert.match(sync, /position_categories table is missing/);
  const docs = read('README.md') + read('SETUP.md');
  assert.match(docs, /Position categories/);
  assert.match(docs, /position_categories/);
  assert.match(docs, /position_teams/);
  assert.match(docs, /Band/);
  assert.match(docs, /Other/);
});
