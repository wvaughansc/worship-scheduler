// Schedule tab view helpers, Run permission, status text and leader-visible copy tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NO_PLANS_MESSAGE,
  RUN_FAILED_MESSAGE,
  RUN_FORBIDDEN_MESSAGE,
  RUN_NOT_SETUP_MESSAGE,
  plansForMonth,
  plansForDisplay,
  plansFromProposal,
  canRunBuild,
  runGuard,
  runStateView,
} from '../engine/schedule-view.js';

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
        { name: 'Todd Singletary', position: '', status: 'confirmed' },
      ],
    },
    {
      id: 'p3',
      date: '2026-04-05',
      title: 'Next month',
      times: [],
      members: [],
    },
  ];
}

test('plansForMonth keeps only that month in date order', () => {
  const plans = plansForMonth(samplePlans(), '2026-03');
  assert.deepEqual(plans.map((p) => p.id), ['p1', 'p2']);
});

test('plansForDisplay shows one row per plan in date order with who is already scheduled', () => {
  const rows = plansForDisplay(samplePlans(), {
    month: '2026-03',
    positionOrder: ['Worship Leader', 'Vocals', 'Keys', 'Drums'],
  });
  assert.equal(rows.length, 2, 'one row per plan, even with several service times');
  assert.deepEqual(rows.map((r) => r.date), ['2026-03-01', '2026-03-15']);
  assert.equal(rows[0].sections.find((s) => s.position === 'Worship Leader').people[0].name, 'Will Vaughan');
  const vocals = rows[0].sections.find((s) => s.position === 'Vocals');
  assert.deepEqual(vocals.people.map((p) => p.name), ['Hannah Williams', 'Jenn Davis']);
  assert.equal(vocals.people.find((p) => p.name === 'Hannah Williams').status, 'confirmed');
  assert.equal(vocals.people.find((p) => p.name === 'Jenn Davis').status, 'unconfirmed');
  assert.ok(!rows[0].sections.some((s) => s.position === 'Drums'), 'declined people are not shown');
  assert.ok(!rows[0].sections.some((s) => /shadow/i.test(s.position)), 'shadow positions are not shown');
  assert.ok(rows[0].sections.some((s) => s.position === 'Team'), 'members with no position go under Team');
  // Position order puts Worship Leader before Vocals before Keys.
  assert.deepEqual(rows[0].sections.map((s) => s.position), ['Worship Leader', 'Vocals', 'Team']);
  assert.equal(rows[1].times.length, 2, 'several service times stay on one plan row');
  assert.equal(rows[1].empty, false);
});

test('plansForDisplay returns an empty list when the month has no plans', () => {
  const rows = plansForDisplay(samplePlans(), { month: '2026-05' });
  assert.deepEqual(rows, []);
  assert.match(NO_PLANS_MESSAGE, /^No plans in Planning Center for this month yet\. Create them in Planning Center first, then run the schedule\.$/);
});

test('plansFromProposal rebuilds the plan list from an old proposal', () => {
  const data = {
    rows: [
      { key: 'p1', planId: 'p1', date: '2026-03-01', title: 'First Sunday', times: [] },
      { key: 'p2', planId: 'p2', date: '2026-03-15', title: '', times: [] },
    ],
    context: {
      existing: {
        p1: [
          { name: 'Will Vaughan', pcoName: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed', shadow: false },
          { name: 'Declined Person', pcoName: 'Declined Person', position: 'Keys', status: 'declined', shadow: false },
        ],
        p2: [],
      },
    },
  };
  const plans = plansFromProposal(data);
  assert.equal(plans.length, 2);
  const rows = plansForDisplay(plans, { month: '2026-03' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].sections[0].position, 'Worship Leader');
  assert.equal(rows[0].sections[0].people[0].name, 'Will Vaughan');
  assert.equal(rows[1].empty, true);
});

test('canRunBuild allows only an active editor for their editable folder', () => {
  const folders = [
    { id: 'greer', enabled: true },
    { id: 'students', enabled: true },
    { id: 'pelham', enabled: false },
  ];
  const editor = { active: true, role: 'editor', is_admin: false, folders: ['students', 'greer'], home_folder: 'greer' };
  assert.equal(canRunBuild(editor, 'greer', folders), true, 'home folder');
  assert.equal(canRunBuild(editor, 'students', folders), false, 'other folder is read-only');
  assert.equal(canRunBuild({ ...editor, role: 'viewer' }, 'greer', folders), false, 'viewer cannot build');
  assert.equal(canRunBuild({ ...editor, active: false }, 'greer', folders), false, 'inactive leader cannot build');
  assert.equal(canRunBuild({ ...editor, is_admin: true }, 'students', folders), true, 'admin editor can build any folder');
  assert.equal(canRunBuild({ ...editor, home_folder: null }, 'greer', folders), true, 'home falls back to the first enabled allowed folder');
  assert.equal(canRunBuild({ ...editor, home_folder: 'missing' }, 'students', folders), false);
  assert.equal(canRunBuild(null, 'greer', folders), false);
});

test('runGuard asks for confirmation only when the month has saved manual edits', () => {
  const none = runGuard({ manual_edits: null });
  assert.equal(none.needsConfirm, false);
  assert.equal(none.message, '');
  const withEdits = runGuard({ manual_edits: { w1: { Keys: ['Sam Jones'] } } });
  assert.equal(withEdits.needsConfirm, true);
  assert.match(withEdits.message, /saved changes/i);
  assert.match(withEdits.message, /Previous versions/i);
  assert.equal(runGuard(null).needsConfirm, false);
});

test('runStateView turns status into plain leader-facing messages', () => {
  assert.equal(runStateView({ ok: true, state: 'queued' }).phase, 'building');
  assert.equal(runStateView({ ok: true, state: 'in_progress' }).phase, 'building');
  const done = runStateView({ ok: true, state: 'finished', conclusion: 'success' });
  assert.equal(done.phase, 'done');
  assert.equal(done.reload, true);
  const failed = runStateView({ ok: true, state: 'finished', conclusion: 'failure' });
  assert.equal(failed.phase, 'error');
  assert.equal(failed.message, RUN_FAILED_MESSAGE);
  assert.equal(runStateView({ ok: true, state: 'finished', conclusion: 'cancelled' }).phase, 'error');
  const notSetup = runStateView({ ok: false, not_set_up: true });
  assert.equal(notSetup.phase, 'error');
  assert.equal(notSetup.message, RUN_NOT_SETUP_MESSAGE);
  assert.equal(runStateView({ ok: false, code: 'not_set_up' }).message, RUN_NOT_SETUP_MESSAGE);
  assert.equal(runStateView({ code: 'forbidden' }).message, RUN_FORBIDDEN_MESSAGE);
  assert.equal(runStateView({ ok: false }).message, RUN_FAILED_MESSAGE);
  assert.equal(RUN_FAILED_MESSAGE, 'Could not build the schedule. Try again in a minute.');
  assert.match(RUN_NOT_SETUP_MESSAGE, /not set up yet\. Ask your admin to check setup\./);
  for (const text of [RUN_FAILED_MESSAGE, RUN_NOT_SETUP_MESSAGE, RUN_FORBIDDEN_MESSAGE, NO_PLANS_MESSAGE]) {
    assert.ok(!/github|workflow|repository|repo\b|token/i.test(text), `plain wording: ${text}`);
  }
});

test('leader-visible page copy has no repository, workflow or setup-file wording', () => {
  const files = ['js/app.js', 'index.html', 'engine/schedule-view.js'];
  const banned = [/github/i, /workflow/i, /repository/i, /js\/config\.js/i, /sql\/schema\.sql/i, /SETUP\.md/i, /run the action/i];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const re of banned) {
      assert.ok(!re.test(text), `${rel} must not show ${re}`);
    }
  }
});

test('favicon and header logo are present', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="favicon\.svg">/);
  assert.match(html, /<img src="assets\/icon\.svg"/);
  assert.ok(fs.existsSync(path.join(root, 'favicon.svg')));
  assert.ok(fs.existsSync(path.join(root, 'assets', 'icon.svg')));
  // Month selector lives in the Schedule tab, not the header.
  assert.ok(!/id="monthInput"[^>]*aria-label="Month"/.test(html), 'header must not contain the month picker');
});
