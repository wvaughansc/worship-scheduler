// Round 15: busy mask for Run, Push to PCO and Undo push, and safe recovery
// when the leader leaves and comes back during one of those actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTION_KEEP_OPEN_NOTE,
  ACTION_MAYBE_FINISHED_MESSAGE,
  ACTION_STALE_MS,
  ACTION_STILL_WORKING_NOTE,
  ACTION_STORAGE_KEY,
  actionIsStale,
  baselineFromRow,
  busyMessage,
  busyNote,
  clearRunningAction,
  createActionRecord,
  normalizeActionRecord,
  pushResultFromRow,
  readRunningAction,
  recoveryDecision,
  recoveredRunView,
  undoResultFromRow,
  writeRunningAction,
} from '../engine/action-overlay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const NOW = Date.parse('2026-12-26T19:00:00Z');

function memStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const row = (overrides = {}) => ({
  folder_id: '1620967',
  month: '2027-01',
  generated_at: '2026-12-26T18:00:00.000Z',
  pushed_at: null,
  push_summary: null,
  ...overrides,
});

// ---------- 1. Overlay messages ----------

test('busy overlay shows plain wording for every step and a still-working note on recovery', () => {
  assert.equal(busyMessage('run'), 'Building the schedule…');
  assert.equal(busyMessage('run', { recover: true }), 'Still building the schedule…');
  assert.equal(busyMessage('push', { phase: 'check' }), 'Checking names…');
  assert.equal(busyMessage('push', { phase: 'check', recover: true }), 'Still checking names…');
  assert.equal(busyMessage('push', { phase: 'sending', people: 8 }), 'Pushing 8 people to Planning Center…');
  assert.equal(busyMessage('push', { phase: 'sending', people: 1 }), 'Pushing 1 person to Planning Center…');
  assert.equal(busyMessage('push', { phase: 'sending', people: 0 }), 'Pushing to Planning Center…');
  assert.equal(busyMessage('undo'), 'Undoing the last push…');
  assert.equal(busyMessage('undo', { recover: true }), 'Still undoing the last push…');

  assert.equal(busyNote('run'), ACTION_KEEP_OPEN_NOTE);
  assert.equal(busyNote('push', { phase: 'check' }), '');
  for (const action of ['run', 'push', 'undo']) {
    assert.equal(busyNote(action, { recover: true }), ACTION_STILL_WORKING_NOTE);
  }
  assert.match(ACTION_STILL_WORKING_NOTE, /Still working/);
  assert.match(ACTION_MAYBE_FINISHED_MESSAGE, /may have finished/i);
  assert.match(ACTION_MAYBE_FINISHED_MESSAGE, /refreshed/i);
  for (const text of [busyMessage('run'), busyMessage('push', { people: 8 }), busyMessage('undo'), ACTION_STILL_WORKING_NOTE, ACTION_MAYBE_FINISHED_MESSAGE]) {
    assert.ok(!/github|workflow|repository|repo\b|token/i.test(text), `plain wording: ${text}`);
    assert.ok(!/not set up/i.test(text), `no setup wording: ${text}`);
  }
});

test('overlay markup and CSS cover the page at once, stay readable and respect reduced motion', () => {
  const html = read('index.html');
  assert.match(html, /id="busyOverlay" class="busy-overlay hidden" role="alertdialog" aria-modal="true" aria-live="assertive"/);
  assert.match(html, /id="busyOverlay"[\s\S]*class="busy-spinner"/);
  assert.match(html, /id="busyText"/);
  assert.match(html, /id="busyNote"/);
  assert.match(html, /id="busyClose"[^>]*>Close<\/button>/);
  const css = read('assets/app.css');
  assert.match(css, /\.busy-overlay\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*100;[^}]*background:\s*rgba\([^)]*0\.7/);
  assert.match(css, /\.busy-card\s*\{[^}]*background:\s*#fff;[^}]*max-width:\s*420px/);
  assert.match(css, /\.busy-spinner\s*\{[^}]*animation:\s*busy-spin/);
  assert.match(css, /@keyframes busy-spin/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.busy-spinner\s*\{\s*animation:\s*none;/);
  assert.ok(!/\.busy-overlay\s*\{[^}]*transition/.test(css), 'mask appears at once with no transition delay');
  assert.match(css, /\.pick-modal\s*\{[^}]*z-index:\s*110/, 'duplicate-name picker stays above the mask');
});

// ---------- 2. Saved running state ----------

test('running action is saved with action, folder, month and start time, and clears cleanly', () => {
  const storage = memStorage();
  const record = createActionRecord({
    action: 'push',
    phase: 'sending',
    folderId: '1620967',
    folderName: 'Greer 9am & 11am Service',
    month: '2027-01',
    startedAt: NOW,
    people: 8,
    baseline: baselineFromRow(row()),
  });
  assert.equal(record.key, '1620967|2027-01');
  assert.equal(record.action, 'push');
  assert.equal(record.people, 8);
  assert.equal(record.startedAt, NOW);
  assert.equal(record.baseline.present, true);
  assert.equal(ACTION_STORAGE_KEY, 'worshipScheduler.runningAction.v1');
  assert.equal(writeRunningAction(storage, record), true);
  assert.ok(storage.map.has(ACTION_STORAGE_KEY));
  const back = readRunningAction(storage);
  assert.deepEqual(back, record);
  assert.equal(actionIsStale(back, NOW + 1000), false);
  assert.equal(actionIsStale(back, NOW + ACTION_STALE_MS + 1), true);
  assert.equal(clearRunningAction(storage), true);
  assert.equal(readRunningAction(storage), null);
  assert.equal(storage.map.size, 0);

  assert.equal(createActionRecord({ action: 'nope', folderId: 'f', month: '2027-01' }), null);
  assert.equal(normalizeActionRecord({ action: 'run' }), null, 'folder and month are required');
  storage.setItem(ACTION_STORAGE_KEY, '{not json');
  assert.equal(readRunningAction(storage), null);
});

// ---------- 3. Recovery states ----------

test('recovered Run: still running polls, finished shows Schedule built, stale or unknown says it may have finished', () => {
  const base = createActionRecord({
    action: 'run',
    folderId: '1620967',
    month: '2027-01',
    startedAt: NOW,
    runId: 'run-42',
    baseline: baselineFromRow(row()),
  });
  const polling = recoveryDecision(base, row(), NOW + 5000);
  assert.equal(polling.status, 'poll_run');
  assert.equal(polling.runId, 'run-42');
  assert.match(polling.message, /Still building the schedule/);
  assert.equal(polling.note, ACTION_STILL_WORKING_NOTE);

  const noId = createActionRecord({ ...base, runId: '' });
  const working = recoveryDecision(noId, row(), NOW + 5000);
  assert.equal(working.status, 'still_working');
  assert.equal(working.refresh, false);

  const finished = recoveryDecision(base, row({ generated_at: '2026-12-26T19:00:05.000Z' }), NOW + 10000);
  assert.equal(finished.status, 'finished');
  assert.equal(finished.action, 'run');
  assert.equal(finished.message, 'Schedule built.');
  assert.equal(finished.error, false);
  assert.equal(finished.refresh, true);

  const stale = recoveryDecision(base, row({ generated_at: '2026-12-26T19:00:05.000Z' }), NOW + ACTION_STALE_MS + 1);
  assert.equal(stale.status, 'unknown');
  assert.equal(stale.stale, true);
  assert.equal(stale.message, ACTION_MAYBE_FINISHED_MESSAGE);
  assert.equal(stale.refresh, true);

  assert.equal(recoveredRunView({ ok: true, state: 'in_progress' }).status, 'still_working');
  assert.equal(recoveredRunView({ ok: true, state: 'finished', conclusion: 'success' }).status, 'finished');
  assert.equal(recoveredRunView({ ok: true, state: 'finished', conclusion: 'failure' }).error, true);
  const noSetup = recoveredRunView({ ok: false, not_set_up: true });
  assert.equal(noSetup.status, 'unknown');
  assert.equal(noSetup.message, ACTION_MAYBE_FINISHED_MESSAGE);
  assert.ok(!/not set up/i.test(noSetup.message));
});

test('recovered Push: finished shows the normal summary with added names, recent stays running, stale clears as unknown', () => {
  const baseline = baselineFromRow(row());
  const base = createActionRecord({ action: 'push', phase: 'sending', folderId: '1620967', month: '2027-01', startedAt: NOW, people: 2, baseline });
  const pushed = row({
    pushed_at: '2026-12-26T19:00:07.000Z',
    push_summary: {
      added: 2,
      already: 1,
      skipped: 1,
      failed: [{ name: 'Chris Davis', date: '2027-01-10', position: 'Vocals', reason: 'Person is not on this team' }],
      added_members: [
        { name: 'Will Vaughan', date: '2027-01-03', position: 'Worship Leader' },
        { name: 'Hannah Williams', date: '2027-01-10', position: 'Vocals' },
      ],
    },
  });
  const done = recoveryDecision(base, pushed, NOW + 10000);
  assert.equal(done.status, 'finished');
  assert.equal(done.action, 'push');
  assert.equal(done.message, 'Added 2 people. 1 already there. 1 skipped.');
  assert.equal(done.error, false);
  assert.equal(done.refresh, true);
  assert.deepEqual(done.result.added_members.map((m) => m.name), ['Will Vaughan', 'Hannah Williams']);
  assert.equal(done.view.addedMembers.length, 2);
  assert.equal(done.view.failed[0].name, 'Chris Davis');
  assert.deepEqual(pushResultFromRow(pushed).added_members.map((m) => m.name), ['Will Vaughan', 'Hannah Williams']);

  const still = recoveryDecision(base, row(), NOW + 5000);
  assert.equal(still.status, 'still_working');
  assert.equal(still.message, 'Still pushing 2 people to Planning Center…');
  assert.equal(still.note, ACTION_STILL_WORKING_NOTE);
  assert.equal(still.refresh, false);

  const check = createActionRecord({ ...base, phase: 'check' });
  assert.equal(recoveryDecision(check, row(), NOW + 5000).status, 'unknown', 'a name check writes nothing and clears at once');

  const stale = recoveryDecision(base, row(), NOW + ACTION_STALE_MS + 1);
  assert.equal(stale.status, 'unknown');
  assert.equal(stale.stale, true);
  assert.equal(stale.message, ACTION_MAYBE_FINISHED_MESSAGE);
});

test('recovered Undo: finished shows the undo result, leftover members are skipped, stale clears as unknown', () => {
  const before = row({
    pushed_at: '2026-12-26T18:30:00.000Z',
    push_summary: { added: 2, already: 0, failed: [], added_members: [
      { name: 'Will Vaughan', date: '2027-01-03', position: 'Worship Leader' },
      { name: 'Hannah Williams', date: '2027-01-10', position: 'Vocals' },
    ] },
  });
  const base = createActionRecord({ action: 'undo', phase: 'sending', folderId: '1620967', month: '2027-01', startedAt: NOW, people: 2, baseline: baselineFromRow(before) });
  assert.equal(base.baseline.addedMembers, 2);

  const cleared = recoveryDecision(base, row({ pushed_at: null, push_summary: null }), NOW + 10000);
  assert.equal(cleared.status, 'finished');
  assert.equal(cleared.action, 'undo');
  assert.equal(cleared.message, 'Removed 2 people from Planning Center. 0 already removed there. 0 skipped.');
  assert.equal(cleared.error, false);
  assert.equal(cleared.refresh, true);

  const partial = recoveryDecision(base, row({
    pushed_at: '2026-12-26T18:30:00.000Z',
    push_summary: { ...before.push_summary, added_members: [{ name: 'Hannah Williams', date: '2027-01-10', position: 'Vocals' }] },
  }), NOW + 10000);
  assert.equal(partial.status, 'finished');
  assert.equal(partial.message, 'Removed 1 person from Planning Center. 0 already removed there. 1 skipped.');
  assert.equal(partial.view.failed[0].name, 'Hannah Williams');
  assert.match(partial.view.failed[0].reason, /Try Undo push again/);
  assert.equal(undoResultFromRow(base, row({ pushed_at: null, push_summary: null })).removed, 2);

  const still = recoveryDecision(base, before, NOW + 5000);
  assert.equal(still.status, 'still_working');
  assert.equal(still.message, 'Still undoing the last push…');
  assert.equal(still.note, ACTION_STILL_WORKING_NOTE);

  const stale = recoveryDecision(base, before, NOW + ACTION_STALE_MS + 1);
  assert.equal(stale.status, 'unknown');
  assert.equal(stale.stale, true);
  assert.equal(stale.message, ACTION_MAYBE_FINISHED_MESSAGE);
  assert.equal(stale.refresh, true);
});

// ---------- 4. The page wires the mask and recovery ----------

test('page shows the mask at once for Run, Push and Undo, locks buttons, and saves the running flag before each request', () => {
  const app = read('js/app.js');
  assert.match(app, /function showBusyOverlay\(/);
  assert.match(app, /function showFinishOverlay\(/);
  assert.match(app, /function putBusy\(record\)\s*\{\s*if \(!record\) return;\s*state\.busy = record;\s*writeRunningAction\(overlayStorage\(\), record\);\s*showBusyOverlay\(record\);/);
  assert.match(app, /function clearBusy\(\)\s*\{\s*state\.busy = null;\s*clearRunningAction\(overlayStorage\(\)\);/);
  assert.match(app, /if \(state\.busy && \(action === 'run-schedule' \|\| action === 'push-pco' \|\| action === 'undo-push' \|\| action === 'delete-proposal'\)\) return;/);
  assert.match(app, /const locked = pushing \|\| !!state\.busy;/);
  assert.match(app, /data-action="push-pco" \$\{locked \? 'disabled' : ''\}/);
  assert.match(app, /data-action="undo-push" \$\{locked \? 'disabled' : ''\}/);
  assert.match(app, /data-action="run-schedule" \$\{busy \? 'disabled' : ''\}/);

  // Run: save the flag before the request, update with run id, clear on finish or error.
  const runStart = app.indexOf('async function startRun()');
  const runEnd = app.indexOf('async function pollRun(', runStart);
  const runSrc = app.slice(runStart, runEnd);
  assert.ok(runSrc.indexOf('putBusy(record);') > 0);
  assert.ok(runSrc.indexOf('putBusy(record);') < runSrc.indexOf('callRunFunction({ action: \'run\''));
  assert.match(runSrc, /clearBusy\(\);/);
  assert.match(runSrc, /showFinishOverlay\(state\.run\.message, 'done'\)/);
  assert.match(runSrc, /showFinishOverlay\(state\.run\.message, 'error'\)/);

  // Push: save while checking names and again before the add-only push.
  const pushStart = app.indexOf("if (action === 'push-pco')");
  const pushEnd = app.indexOf("if (action === 'undo-push')", pushStart);
  const pushSrc = app.slice(pushStart, pushEnd);
  assert.ok(pushSrc.indexOf('putBusy(checkRecord);') < pushSrc.indexOf("action: 'check'"));
  assert.ok(pushSrc.indexOf('putBusy(sendRecord);') < pushSrc.indexOf("action: 'push', picks"));
  assert.ok(pushSrc.indexOf('clearBusy();\n        hideOverlay();') < pushSrc.indexOf('askAmbiguousPicks('), 'mask hides while the leader picks or confirms');
  assert.match(pushSrc, /showFinishOverlay\(view\.message, view\.ok \? 'done' : 'error'\)/);

  // Undo: save before the undo request and show the finish or error message.
  const undoStart = app.indexOf("if (action === 'undo-push')");
  const undoEnd = app.indexOf('// Rules', undoStart);
  const undoSrc = app.slice(undoStart, undoEnd);
  assert.ok(undoSrc.indexOf('putBusy(undoRecord);') < undoSrc.indexOf('await callPushFunction'));
  assert.match(undoSrc, /showFinishOverlay\(view\.message, view\.ok \? 'done' : 'error'\)/);
  assert.match(undoSrc, /showFinishOverlay\(UNDO_FAILED_MESSAGE, 'error'\)/);
});

test('page checks the saved action on load and when visible, never shows a setup error on recovery, and refreshes from Supabase', () => {
  const app = read('js/app.js');
  assert.match(app, /document\.addEventListener\('visibilitychange', \(\) => \{\s*if \(document\.visibilityState === 'visible'\) recoverRunningAction\(\);/);
  assert.match(app, /window\.addEventListener\('pageshow', \(\) => recoverRunningAction\(\)\);/);
  assert.match(app, /const savedAction = readRunningAction\(overlayStorage\(\)\);/);
  assert.match(app, /await recoverRunningAction\(\);/);
  const start = app.indexOf('async function recoverRunningAction()');
  const end = app.indexOf('function bannerForSummary(', start);
  const src = app.slice(start, end);
  assert.ok(src.length > 400);
  assert.match(src, /if \(state\.busy \|\| state\.recovering\) return;/);
  assert.match(src, /recoveryDecision\(record, row, Date\.now\(\)\)/);
  assert.match(src, /recoveredRunView\(resp\)/);
  assert.match(src, /ACTION_STILL_WORKING_NOTE/);
  assert.match(src, /ACTION_MAYBE_FINISHED_MESSAGE/);
  assert.match(src, /clearBusy\(\);/);
  assert.match(src, /state\.recovering = false;/);
  assert.match(app, /if \(isCurrent\(\)\) await loadSchedule\(\);/);
  assert.ok(!/RUN_NOT_SETUP_MESSAGE|PUSH_NOT_SETUP_MESSAGE|not_set_up/.test(src), 'recovery never shows a setup error');
  assert.ok(!/not set up/i.test(src));
});

test('docs cover the busy mask and returning mid-action', () => {
  const docs = read('README.md') + '\n' + read('SETUP.md');
  assert.match(docs, /busy mask/i);
  assert.match(docs, /Building the schedule/);
  assert.match(docs, /Checking names/);
  assert.match(docs, /Pushing .* Planning Center/);
  assert.match(docs, /Undoing the last push/);
  assert.match(docs, /may have finished/i);
  assert.match(docs, /three minutes|3 minutes/);
  assert.match(docs, /reduced motion/i);
});
