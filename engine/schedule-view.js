// Pure helpers for the Schedule tab: "In Planning Center" rows, the Run button
// permission check, the replace-with-manual-edits guard, and plain status text.
// No DOM and no network, so they can be tested and reused on the page.

import { dateParts } from './dates.js';

export const NO_PLANS_MESSAGE =
  'No plans in Planning Center for this month yet. Create them in Planning Center first, then run the schedule.';
export const RUN_NOT_SETUP_MESSAGE =
  'Building from the page is not set up yet. Ask your admin to check setup.';
export const RUN_FAILED_MESSAGE = 'Could not build the schedule. Try again in a minute.';
export const RUN_FORBIDDEN_MESSAGE = 'Only an editor for this folder can build the schedule.';

function cleanStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'c' || s.startsWith('confirm')) return 'confirmed';
  if (s === 'u' || s.startsWith('unconfirm') || s.startsWith('pend')) return 'unconfirmed';
  if (s === 'd' || s.startsWith('declin')) return 'declined';
  return s;
}

function isShadowPosition(pos) {
  return /shadow/i.test(String(pos || ''));
}

// All plans in a YYYY-MM month, in date order (one entry per plan, even when the
// plan has several service times).
export function plansForMonth(plans, month) {
  const list = Array.isArray(plans) ? plans : [];
  return list
    .filter((p) => p && (!month || String(p.date || '').startsWith(month)))
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.id || '').localeCompare(String(b.id || '')));
}

// Fallback for old proposals saved before plan months were stored separately:
// rebuild the plan list from the proposal's rows and kept Planning Center entries.
export function plansFromProposal(data) {
  if (!data || !Array.isArray(data.rows) || !data.rows.length) return [];
  const existing = (data.context && data.context.existing) || {};
  return data.rows.map((row) => ({
    id: row.planId || row.key,
    date: row.date,
    title: row.title || '',
    times: row.times || [],
    members: (existing[row.key] || []).map((m) => ({
      name: m.pcoName || m.name || '',
      position: m.position || '',
      status: m.status || '',
      shadow: !!m.shadow,
    })),
  }));
}

// Turn stored Planning Center plans into rows for the read-only
// "In Planning Center" table: one row per plan in date order, grouped by position.
export function plansForDisplay(plans, options = {}) {
  const positionOrder = Array.isArray(options.positionOrder) ? options.positionOrder : [];
  const list = options.month ? plansForMonth(plans, options.month) : plansForMonth(plans, '');
  const orderIndex = (pos) => {
    const i = positionOrder.indexOf(pos);
    return i === -1 ? 999 : i;
  };
  return list.map((plan) => {
    const sections = new Map();
    for (const m of Array.isArray(plan.members) ? plan.members : []) {
      const name = String((m && m.name) || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const status = cleanStatus(m.status);
      if (status === 'declined') continue;
      if (m.shadow || isShadowPosition(m.position)) continue;
      const position = String(m.position || '').replace(/\s+/g, ' ').trim() || 'Team';
      if (!sections.has(position)) sections.set(position, new Map());
      const people = sections.get(position);
      const prev = people.get(name);
      // confirmed wins over unconfirmed for the same person and position
      people.set(name, prev === 'confirmed' ? 'confirmed' : status || prev || '');
    }
    const grouped = [...sections.entries()]
      .map(([position, people]) => ({
        position,
        people: [...people.entries()]
          .map(([name, status]) => ({ name, status }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => orderIndex(a.position) - orderIndex(b.position) || a.position.localeCompare(b.position));
    return {
      id: String(plan.id || ''),
      date: String(plan.date || ''),
      label: dateParts(plan.date).label,
      title: plan.title || '',
      times: plan.times || [],
      sections: grouped,
      empty: !grouped.length,
    };
  });
}

// Same rule as the app's editor check: active editor, admin or home folder.
export function canRunBuild(allow, folderId, folders = []) {
  if (!allow || !allow.active) return false;
  if (allow.role !== 'editor') return false;
  if (allow.is_admin) return true;
  const ids = Array.isArray(allow.folders) ? allow.folders : [];
  if (!ids.includes(folderId)) return false;
  const allowed = (Array.isArray(folders) ? folders : []).filter((f) => f && ids.includes(f.id));
  const home = allow.home_folder && ids.includes(allow.home_folder)
    ? allow.home_folder
    : ((allowed.find((f) => f.enabled) || allowed[0] || {}).id || '');
  return home === folderId;
}

// A run replaces the proposal. If the month has saved manual edits, ask first.
export function runGuard(row) {
  const hasEdits = !!(row && row.manual_edits != null);
  return {
    needsConfirm: hasEdits,
    message: hasEdits
      ? 'This month has saved changes. Building again replaces them with a fresh proposal. The current version is kept under Previous versions so you can restore it. Continue?'
      : '',
  };
}

// Map the function response to what the page shows. Plain words only: no
// technical or service names reach the leader.
export function runStateView(resp) {
  if (!resp || resp.not_set_up || resp.code === 'not_set_up') {
    return { phase: 'error', message: RUN_NOT_SETUP_MESSAGE, done: false };
  }
  if (!resp.ok) {
    if (resp.code === 'forbidden') return { phase: 'error', message: RUN_FORBIDDEN_MESSAGE, done: false };
    return { phase: 'error', message: RUN_FAILED_MESSAGE, done: false };
  }
  const state = String(resp.state || '').toLowerCase();
  if (state === 'finished' || state === 'completed') {
    if (String(resp.conclusion || '').toLowerCase() === 'success') {
      return { phase: 'done', message: 'Schedule built.', done: true, reload: true };
    }
    return { phase: 'error', message: RUN_FAILED_MESSAGE, done: true };
  }
  if (state === 'queued' || state === 'requested' || state === 'waiting' || state === 'pending') {
    return { phase: 'building', message: 'Building… waiting to start.', done: false };
  }
  if (state === 'in_progress' || state === 'running') {
    return { phase: 'building', message: 'Building… this can take a minute.', done: false };
  }
  return { phase: 'building', message: 'Building…', done: false };
}
