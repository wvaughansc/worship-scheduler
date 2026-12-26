// Busy-mask wording, saved running-action state and recovery decisions for the
// Run, Push to PCO and Undo push buttons. Plain words only: nothing technical
// reaches the leader.
import { pushStateView, runStateView, undoStateView } from './schedule-view.js';

export const ACTION_STORAGE_KEY = 'worshipScheduler.runningAction.v1';
export const ACTION_STALE_MS = 3 * 60 * 1000;
export const ACTION_MAYBE_FINISHED_MESSAGE = 'The last action may have finished. The schedule and proposal were refreshed.';
export const ACTION_STILL_WORKING_NOTE = 'Still working. Checking the result. Keep this page open.';
export const ACTION_KEEP_OPEN_NOTE = 'This can take a minute. Keep this page open.';

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function oneOfAction(value) {
  return value === 'run' || value === 'push' || value === 'undo' ? value : '';
}

// Short plain message shown in the busy mask for each step.
export function busyMessage(action, options = {}) {
  const act = oneOfAction(action);
  const phase = String(options.phase || '');
  const people = num(options.people);
  const recovering = !!options.recover;
  if (act === 'run') return recovering ? 'Still building the schedule…' : 'Building the schedule…';
  if (act === 'push') {
    if (phase === 'check') return recovering ? 'Still checking names…' : 'Checking names…';
    if (people > 0) {
      return `${recovering ? 'Still pushing' : 'Pushing'} ${people} ${people === 1 ? 'person' : 'people'} to Planning Center…`;
    }
    return recovering ? 'Still pushing to Planning Center…' : 'Pushing to Planning Center…';
  }
  if (act === 'undo') return recovering ? 'Still undoing the last push…' : 'Undoing the last push…';
  return recovering ? 'Still working…' : 'Working…';
}

// Small line under the busy message. On recovery it says the action is still
// working and that the page is checking the result.
export function busyNote(action, options = {}) {
  if (options.recover) return ACTION_STILL_WORKING_NOTE;
  const act = oneOfAction(action);
  if (act === 'push' && String(options.phase || '') === 'check') return '';
  return ACTION_KEEP_OPEN_NOTE;
}

// What the schedule row looked like before the action. Used after a reload to
// tell whether the action changed it while the leader was away.
export function baselineFromRow(row) {
  const r = row && typeof row === 'object' ? row : null;
  const summary = r && r.push_summary && typeof r.push_summary === 'object' ? r.push_summary : null;
  const members = summary && Array.isArray(summary.added_members) ? summary.added_members.filter(Boolean) : [];
  return {
    present: !!r,
    generatedAt: r && r.generated_at ? String(r.generated_at) : '',
    pushedAt: r && r.pushed_at ? String(r.pushed_at) : '',
    addedMembers: members.length,
    summaryAdded: summary && Number.isFinite(Number(summary.added)) ? Number(summary.added) : null,
  };
}

export function normalizeBaseline(value) {
  const b = value && typeof value === 'object' ? value : {};
  return {
    present: !!b.present,
    generatedAt: b.generatedAt ? String(b.generatedAt) : '',
    pushedAt: b.pushedAt ? String(b.pushedAt) : '',
    addedMembers: num(b.addedMembers),
    summaryAdded: b.summaryAdded != null && Number.isFinite(Number(b.summaryAdded)) ? Number(b.summaryAdded) : null,
  };
}

// Saved before a request goes out: which action, folder, month, start time,
// and the small before-picture used for recovery.
export function createActionRecord(input = {}) {
  const action = oneOfAction(input.action);
  if (!action) return null;
  const folderId = String(input.folderId || '');
  const month = String(input.month || '');
  if (!folderId || !month) return null;
  const startedAt = Number.isFinite(Number(input.startedAt)) ? Number(input.startedAt) : Date.now();
  const phase = String(input.phase || (action === 'push' ? 'sending' : action === 'undo' ? 'sending' : 'building'));
  return {
    id: String(input.id || `${action}:${folderId}:${month}:${startedAt}`),
    action,
    phase,
    folderId,
    folderName: String(input.folderName || ''),
    month,
    key: `${folderId}|${month}`,
    startedAt,
    people: num(input.people),
    runId: input.runId ? String(input.runId) : '',
    baseline: normalizeBaseline(input.baseline),
  };
}

export function normalizeActionRecord(value) {
  if (!value || typeof value !== 'object') return null;
  return createActionRecord(value);
}

export function actionIsStale(record, now = Date.now()) {
  if (!record) return false;
  const started = Number(record.startedAt);
  if (!Number.isFinite(started)) return true;
  return Math.max(0, Number(now) - started) > ACTION_STALE_MS;
}

function storageOrNull(storage) {
  if (storage) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (e) {
    return null;
  }
}

export function readRunningAction(storage) {
  const s = storageOrNull(storage);
  if (!s || typeof s.getItem !== 'function') return null;
  try {
    const raw = s.getItem(ACTION_STORAGE_KEY);
    if (!raw) return null;
    const record = normalizeActionRecord(JSON.parse(raw));
    if (!record) {
      if (typeof s.removeItem === 'function') s.removeItem(ACTION_STORAGE_KEY);
      return null;
    }
    return record;
  } catch (e) {
    return null;
  }
}

export function writeRunningAction(storage, record) {
  const s = storageOrNull(storage);
  if (!s || typeof s.setItem !== 'function') return false;
  try {
    s.setItem(ACTION_STORAGE_KEY, JSON.stringify(record));
    return true;
  } catch (e) {
    return false;
  }
}

export function clearRunningAction(storage) {
  const s = storageOrNull(storage);
  if (!s || typeof s.removeItem !== 'function') return false;
  try {
    s.removeItem(ACTION_STORAGE_KEY);
    return true;
  } catch (e) {
    return false;
  }
}

// Build the normal push result from the saved push summary on the schedule row.
export function pushResultFromRow(row) {
  const r = row && typeof row === 'object' ? row : {};
  const sum = r.push_summary && typeof r.push_summary === 'object' ? r.push_summary : {};
  const members = Array.isArray(sum.added_members) ? sum.added_members.filter(Boolean) : [];
  const added = Number.isFinite(Number(sum.added)) ? Number(sum.added) : members.length;
  const already = Number.isFinite(Number(sum.already)) ? Number(sum.already) : 0;
  const failed = Array.isArray(sum.failed) ? sum.failed.filter(Boolean) : [];
  return {
    ok: true,
    action: 'push',
    added,
    already,
    failed,
    pushed_at: r.pushed_at ? String(r.pushed_at) : '',
    added_members: members,
  };
}

// Build the normal undo result after a reload. The saved before-picture tells
// how many people the last push added; any that remain are the skipped ones.
export function undoResultFromRow(record, row) {
  const r = row && typeof row === 'object' ? row : {};
  const before = num(record && record.baseline && record.baseline.addedMembers);
  const sum = r.push_summary && typeof r.push_summary === 'object' ? r.push_summary : null;
  const remaining = sum && Array.isArray(sum.added_members) ? sum.added_members.filter(Boolean) : [];
  const removed = Math.max(0, before - remaining.length);
  const failed = remaining.map((m) => ({
    name: String((m && m.name) || ''),
    position: String((m && m.position) || ''),
    date: String((m && m.date) || ''),
    reason: 'Could not be removed. Try Undo push again.',
  }));
  return {
    ok: true,
    action: 'undo',
    removed,
    already_gone: 0,
    failed,
    cleared: !r.pushed_at && !sum,
  };
}

// Turn a run status answer into a recovery outcome. A setup or network answer
// during recovery is never shown as a setup error; it becomes "may have
// finished" and refreshes the page.
export function recoveredRunView(resp) {
  if (!resp || resp.not_set_up || resp.not_deployed || resp.code === 'not_set_up') {
    return { status: 'unknown', message: ACTION_MAYBE_FINISHED_MESSAGE, refresh: true, clear: true };
  }
  const view = runStateView(resp);
  if (view.phase === 'building') {
    return { status: 'still_working', message: 'Still building the schedule…', note: ACTION_STILL_WORKING_NOTE, refresh: false, clear: false };
  }
  if (view.phase === 'done') {
    return { status: 'finished', action: 'run', result: resp, message: view.message || 'Schedule built.', refresh: true, clear: true, error: false };
  }
  return { status: 'finished', action: 'run', result: null, message: view.message, refresh: true, clear: true, error: true };
}

// Decide what to show when a saved action is found on page load or when the
// page becomes visible again. row is the current schedule row (or null).
export function recoveryDecision(record, row, now = Date.now()) {
  const rec = normalizeActionRecord(record);
  if (!rec) {
    return { status: 'unknown', stale: false, message: ACTION_MAYBE_FINISHED_MESSAGE, refresh: true, clear: true };
  }
  if (actionIsStale(rec, now)) {
    return { status: 'unknown', stale: true, message: ACTION_MAYBE_FINISHED_MESSAGE, refresh: true, clear: true };
  }
  const after = baselineFromRow(row);
  const before = rec.baseline;

  if (rec.action === 'run') {
    const changed = after.present && (!before.present || (after.generatedAt && after.generatedAt !== before.generatedAt));
    if (changed) {
      return { status: 'finished', action: 'run', result: { ok: true, state: 'finished', conclusion: 'success' }, message: 'Schedule built.', refresh: true, clear: true, error: false };
    }
    if (rec.runId) {
      return { status: 'poll_run', action: 'run', runId: rec.runId, message: 'Still building the schedule…', note: ACTION_STILL_WORKING_NOTE, refresh: false, clear: false };
    }
    return { status: 'still_working', action: 'run', message: 'Still building the schedule…', note: ACTION_STILL_WORKING_NOTE, refresh: false, clear: false };
  }

  if (rec.action === 'push') {
    const changed = after.present && !!after.pushedAt && (after.pushedAt !== before.pushedAt || after.summaryAdded !== before.summaryAdded);
    if (changed) {
      const result = pushResultFromRow(row);
      const view = pushStateView(result);
      return { status: 'finished', action: 'push', result, view, message: view.message, refresh: true, clear: true, error: !view.ok };
    }
    // A name check never writes to the schedule. After a reload, nothing was
    // pushed from that check, so clear it at once and refresh the page.
    if (rec.phase === 'check') {
      return { status: 'unknown', stale: false, message: ACTION_MAYBE_FINISHED_MESSAGE, refresh: true, clear: true };
    }
    return {
      status: 'still_working',
      action: 'push',
      message: busyMessage('push', { phase: rec.phase, people: rec.people, recover: true }),
      note: ACTION_STILL_WORKING_NOTE,
      refresh: false,
      clear: false,
    };
  }

  // Undo.
  const changed = after.present && (after.pushedAt !== before.pushedAt || after.addedMembers < before.addedMembers);
  if (changed) {
    const result = undoResultFromRow(rec, row);
    const view = undoStateView(result);
    return { status: 'finished', action: 'undo', result, view, message: view.message, refresh: true, clear: true, error: !view.ok };
  }
  return {
    status: 'still_working',
    action: 'undo',
    message: busyMessage('undo', { recover: true }),
    note: ACTION_STILL_WORKING_NOTE,
    refresh: false,
    clear: false,
  };
}
