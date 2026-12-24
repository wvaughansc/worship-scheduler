// Round 6: sync refreshes data only; proposals are built only when asked
// (Run button dispatches the workflow with build: true). Page never creates a
// proposal on load and shows a refresh hint for months never synced.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NOT_REFRESHED_NOTE,
  PCO_NOTE,
  NO_PLANS_MESSAGE,
  scheduleBoxState,
} from '../engine/schedule-view.js';
import { syncBuildMode } from '../scripts/sync-mode.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('sync build mode: normal run and hand dispatch without build do not build proposals', () => {
  assert.equal(syncBuildMode([], {}), false, 'normal Actions run (no env)');
  assert.equal(syncBuildMode([], { BUILD: '' }), false, 'cron run with empty input');
  assert.equal(syncBuildMode([], { BUILD: 'false' }), false, 'hand dispatch without build');
  assert.equal(syncBuildMode(['--month', '2026-03'], {}), false, 'month/folder only');
});

test('sync build mode: Run dispatches with build true and builds a proposal', () => {
  assert.equal(syncBuildMode([], { BUILD: 'true' }), true, 'workflow input build: true');
  assert.equal(syncBuildMode([], { BUILD: 'TRUE' }), true);
  assert.equal(syncBuildMode(['--build'], {}), true, 'local --build');
});

test('workflow has a build input that defaults to false and passes BUILD to the sync script', () => {
  const yml = read('.github/workflows/schedule.yml');
  assert.match(yml, /^\s+build:\s*$/m, 'build input exists');
  const buildInput = yml.slice(yml.indexOf('      build:'));
  assert.match(buildInput, /type:\s*boolean/);
  assert.match(buildInput, /default:\s*false/, 'hand dispatch without build does not build');
  assert.match(yml, /BUILD:\s*\$\{\{\s*inputs\.build\s*\}\}/, 'sync receives the build input');
  // The cron run has no inputs, so it only refreshes data.
  assert.match(yml, /schedule:\s*\n\s*#[\s\S]*?- cron:/);
  // Never hard-code build true in the workflow.
  assert.ok(!/BUILD:\s*['"]?true/i.test(yml));
});

test('Edge Function Run dispatch asks the workflow to build a proposal', () => {
  const fn = read('supabase/functions/run-schedule/index.ts');
  // Round 9: the dispatch also carries the AV choice for this run.
  assert.match(fn, /inputs:\s*\{\s*month,\s*folder:\s*folderId,\s*build:\s*'true',\s*ignore_av:\s*ignoreAvInput\s*\}/);
  assert.match(fn, /actions\/workflows\/schedule\.yml\/dispatches/);
});

test('sync script saves schedule_plans on every run but writes schedules only when build is on', () => {
  const sync = read('scripts/sync.mjs');
  assert.match(sync, /import \{ syncBuildMode \} from '\.\/sync-mode\.mjs'/);
  assert.match(sync, /const build = syncBuildMode\(process\.argv\.slice\(2\), process\.env\)/);
  const plansAt = sync.indexOf("'schedule_plans'");
  const buildGuardAt = sync.indexOf('if (!build) {');
  const buildCallAt = sync.indexOf('const proposal = buildProposal(');
  const schedulesAt = sync.indexOf("'schedules'");
  assert.ok(plansAt > 0, 'sync writes schedule_plans');
  assert.ok(buildGuardAt > plansAt, 'the build guard comes after schedule_plans is saved');
  assert.ok(buildCallAt > buildGuardAt, 'buildProposal only runs after the build guard');
  assert.ok(schedulesAt > buildCallAt, 'schedules is only written inside the build path');
  // Only one schedules write, and it is inside the build path.
  assert.equal((sync.match(/'schedules'/g) || []).length, 1);
  assert.ok(sync.slice(buildGuardAt, schedulesAt).includes('continue;'), 'skips the build and leaves saved proposals alone');
  // The skip path does not write schedules or call buildProposal before continuing.
  const skipBlock = sync.slice(buildGuardAt, buildCallAt);
  assert.ok(!skipBlock.includes("'schedules'"));
  assert.ok(!skipBlock.includes('buildProposal'));
  // Schedule history trigger and manual edits are untouched (only upsert still exists).
  assert.match(sync, /data: proposal/);
  assert.match(sync, /manual_edits: null/);
});

test('page shows the PCO-only box when no proposal exists and does not create one on load', () => {
  const box = scheduleBoxState({ hasProposal: false, planCount: 2, synced: true });
  assert.equal(box.title, 'In Planning Center');
  assert.equal(box.note, PCO_NOTE);
  assert.equal(box.showSwitch, false);
  assert.equal(box.defaultMode, 'pco');
  assert.equal(box.noPlans, false);
  assert.equal(box.refreshNote, '');
  // With a proposal the box is Proposed with the switch, as before.
  const proposed = scheduleBoxState({ hasProposal: true, planCount: 2, synced: true });
  assert.equal(proposed.title, 'Proposed Schedule');
  assert.equal(proposed.showSwitch, true);
  assert.equal(proposed.defaultMode, 'proposed');

  const app = read('js/app.js');
  // loadSchedule only reads: no insert, upsert, update or delete.
  const load = app.slice(app.indexOf('async function loadSchedule()'), app.indexOf('function candidateNamesFor('));
  assert.ok(load.length > 100);
  assert.ok(!/\.(insert|upsert|update|delete)\(/.test(load), 'loadSchedule must not write anything');
  assert.ok(!/startRun\(|callRunFunction\(/.test(load), 'loadSchedule must not start a build');
  // The Run button calls the Edge Function with build handled server side.
  assert.match(app, /callRunFunction\(\{ action: 'run', folderId: state\.folder\.id, month: state\.month \}\)/);
  // No auto build on page load.
  assert.ok(!/runGuard\(|startRun\(/.test(app.slice(app.indexOf('async function boot()'))));
  // Page passes the sync state to the box.
  assert.match(app, /scheduleBoxState\(\{ hasProposal, planCount, synced \}\)/);
});

test('a month never synced shows the refresh hint inside the one box', () => {
  assert.equal(NOT_REFRESHED_NOTE, 'This month has not been refreshed from Planning Center recently.');
  const pcoOnly = scheduleBoxState({ hasProposal: false, planCount: 0, synced: false });
  assert.equal(pcoOnly.title, 'In Planning Center');
  assert.equal(pcoOnly.noPlans, true);
  assert.equal(pcoOnly.refreshNote, NOT_REFRESHED_NOTE);
  const proposed = scheduleBoxState({ hasProposal: true, planCount: 2, synced: false });
  assert.equal(proposed.title, 'Proposed Schedule');
  assert.equal(proposed.refreshNote, NOT_REFRESHED_NOTE);
  const app = read('js/app.js');
  assert.match(app, /const synced = !!\(s && s\.planMonth\)/);
  assert.match(app, /if \(box\.refreshNote\)/);
  // The create-plans message stays inside the same box.
  assert.match(NO_PLANS_MESSAGE, /Create them in Planning Center first/);
});
