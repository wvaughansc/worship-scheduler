// Pure helpers for the Schedule tab: the single schedule box (Proposed /
// In Planning Center), the shared schedule table model, the Run button
// permission check, the replace-with-manual-edits guard, and plain status text.
// No DOM and no network, so they can be tested and reused on the page.

import { dateParts, isPastMonth, monthLabel } from './dates.js';
import { isAvCategory } from './categories.js';

export const NO_PLANS_MESSAGE =
  'No plans in Planning Center for this month yet. Create them in Planning Center first, then run the schedule.';
export const RUN_NOT_SETUP_MESSAGE =
  'Building from the page is not set up yet. Ask your admin to check setup.';
export const RUN_FAILED_MESSAGE = 'Could not build the schedule. Try again in a minute.';
export const RUN_FORBIDDEN_MESSAGE = 'Only an editor for this folder can build the schedule.';
export const PUSH_NOT_SETUP_MESSAGE = 'Pushing to Planning Center is not set up yet. Ask your admin to check setup.';
export const PUSH_FAILED_MESSAGE = 'Could not push the proposal to Planning Center. Try again in a minute.';
export const PUSH_FORBIDDEN_MESSAGE = 'Only an editor for this folder can push it to Planning Center.';
export const PUSH_WRONG_CAMPUS_MESSAGE = 'Only your home campus can be pushed to Planning Center. Enter other campuses in Planning Center by hand.';
export const PUSH_NO_PROPOSAL_MESSAGE = 'There is no saved proposal for this month.';
export const PUSH_EMPTY_MESSAGE = 'This proposal has no people to push.';
export const PUSH_WRITE_REFUSED_MESSAGE = 'Planning Center did not allow the change. Ask your admin to check the Planning Center connection.';
export const PUSH_PAST_MONTH_MESSAGE = "You can't push a past month. Check the year.";
export const PAST_MONTH_PICK_MESSAGE = "You can't pick a past month. Check the year.";
export const MONTH_PAST_WARNING_TAIL = 'Check the year.';
export const UNDO_NOTHING_MESSAGE = 'There is nothing to undo for this proposal.';
export const UNDO_FAILED_MESSAGE = 'Could not undo the push. Try again in a minute.';
export const PCO_NOTE = 'Existing plan in Planning Center';
export const AV_HIDDEN_NOTE = 'AV positions hidden for this folder.';
export const NOT_REFRESHED_NOTE = 'This month has not been refreshed from Planning Center recently.';
export const LOADING_PLANS_MESSAGE = 'Loading plans from Planning Center...';
export const UPDATING_PLANS_MESSAGE = 'Updating...';
export const PLANS_FETCH_FAILED_MESSAGE = 'Could not load the latest plans from Planning Center.';
export const PLANS_BUSY_MESSAGE = 'Planning Center is busy right now. Saved plans are still shown.';
export const PLAN_STALE_MS = 10 * 60 * 1000;
export const PLAN_PREFETCH_MAX_IN_FLIGHT = 2;

// True when the page should ask month-plans for fresh Planning Center plans:
// no schedule_plans row for the folder and month, or its synced_at is older
// than 10 minutes.
export function needsPlanRefresh(planMonth, now = Date.now(), staleMs = PLAN_STALE_MS) {
  if (!planMonth) return true;
  const syncedAt = Date.parse(planMonth.synced_at || '');
  if (!Number.isFinite(syncedAt)) return true;
  return now - syncedAt > staleMs;
}

// What the schedule box shows while plans are loaded:
// - no saved row: the loading message.
// - saved but stale row: render it right away with a small "Updating..." hint.
// - fresh row: no hint and no fetch.
export function planLoadState(planMonth, now = Date.now()) {
  const refresh = needsPlanRefresh(planMonth, now);
  return { refresh, loading: refresh && !planMonth, updating: refresh && !!planMonth };
}

// Move a YYYY-MM month by delta months (for example -1 or +1).
export function shiftPlanMonth(month, delta) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || '').trim());
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + Number(delta || 0), 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// Ordered months to quietly prefetch in the background:
// current folder: previous, current, next; other folders: current, next.
// Each folder and month appears at most once.
export function planPrefetchTargets(options = {}) {
  const currentFolderId = String(options.currentFolderId || '').trim();
  const month = String(options.month || '').trim();
  const targets = [];
  const seen = new Set();
  const add = (folderId, m) => {
    const id = String(folderId || '').trim();
    if (!id || !/^\d{4}-\d{2}$/.test(m)) return;
    const key = `${id}|${m}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ folderId: id, month: m });
  };
  if (currentFolderId) {
    add(currentFolderId, shiftPlanMonth(month, -1));
    add(currentFolderId, month);
    add(currentFolderId, shiftPlanMonth(month, 1));
  }
  for (const id of Array.isArray(options.otherFolderIds) ? options.otherFolderIds : []) {
    if (String(id || '').trim() === currentFolderId) continue;
    add(id, month);
    add(id, shiftPlanMonth(month, 1));
  }
  return targets;
}

// What the page does with the month-plans function response.
// - ok with plans: use the fresh plans (saved or empty) and their synced_at.
// - function missing or unreachable (not_deployed): silent fallback to the
//   saved schedule_plans row, no error note.
// - other failure: keep saved plans and show a plain note. busy is true when
//   Planning Center rate-limited the request (429), and detail is a safe code.
export function planRefreshResult(resp, ctx = {}) {
  if (!resp || resp.not_deployed) {
    return { updated: false, error: false, silent: true, planMonth: null, busy: false, detail: '' };
  }
  if (resp.ok && Array.isArray(resp.plans)) {
    const syncedAt = resp.synced_at || new Date(ctx.now == null ? Date.now() : ctx.now).toISOString();
    return {
      updated: true,
      error: false,
      silent: false,
      busy: false,
      detail: '',
      planMonth: {
        folder_id: String(ctx.folderId || ''),
        month: String(ctx.month || ''),
        plans: resp.plans,
        synced_at: syncedAt,
      },
    };
  }
  const busy = resp.code === 'rate_limited' || /429/.test(String(resp.detail || ''));
  return {
    updated: false,
    error: true,
    silent: false,
    planMonth: null,
    busy,
    detail: String(resp.detail || resp.code || ''),
  };
}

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

function collapse(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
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

// Planning Center plan members grouped by position: one plan -> Map(position ->
// [{ name, status }]). Declined people, shadow entries and (when hideAv is set)
// AV-category positions are left out. Confirmed wins over unconfirmed for the
// same person.
function pcoSections(plan, hideAv, positionCategories = {}) {
  const sections = new Map();
  for (const m of Array.isArray(plan && plan.members) ? plan.members : []) {
    const name = collapse(m && m.name);
    if (!name) continue;
    const status = cleanStatus(m.status);
    if (status === 'declined') continue;
    if (m.shadow || isShadowPosition(m.position)) continue;
    const position = collapse(m.position) || 'Team';
    if (hideAv && isAvCategory(position, positionCategories)) continue;
    if (!sections.has(position)) sections.set(position, new Map());
    const people = sections.get(position);
    const prev = people.get(name);
    people.set(name, prev === 'confirmed' ? 'confirmed' : status || prev || '');
  }
  const out = new Map();
  for (const [position, people] of sections) {
    out.set(
      position,
      [...people.entries()]
        .map(([name, status]) => ({ name, status }))
        .sort((a, b) => a.name.localeCompare(b.name))
    );
  }
  return out;
}

function orderPosition(position, positionOrder) {
  const i = positionOrder.indexOf(position);
  return i === -1 ? 999 : i;
}

// Turn stored Planning Center plans into rows for the read-only
// "In Planning Center" table: one row per plan in date order, grouped by position.
export function plansForDisplay(plans, options = {}) {
  const positionOrder = Array.isArray(options.positionOrder) ? options.positionOrder : [];
  const list = options.month ? plansForMonth(plans, options.month) : plansForMonth(plans, '');
  const hideAv = !!options.hideAv;
  const positionCategories = options.positionCategories || {};
  return list.map((plan) => {
    const byPosition = pcoSections(plan, hideAv, positionCategories);
    const grouped = [...byPosition.entries()]
      .map(([position, people]) => ({ position, people }))
      .sort((a, b) => orderPosition(a.position, positionOrder) - orderPosition(b.position, positionOrder) || a.position.localeCompare(b.position));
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

// ---------- One schedule box ----------

// What the single schedule box shows for the month.
// - A proposal exists: title "Proposed Schedule", with a two-part switch
//   ("Proposed" / "In Planning Center") that defaults to Proposed.
// - No proposal yet: the same box is titled "In Planning Center", with a short
//   note. When the month has no Planning Center plans, noPlans is true and the
//   "Create plans in Planning Center first" message stays inside the box.
// - synced is false when schedule_plans has no row for this folder and month
//   (the month was never refreshed from Planning Center). A small hint asks
//   the leader to refresh it.
export function scheduleBoxState({ hasProposal, planCount, synced = true } = {}) {
  const refreshNote = synced ? '' : NOT_REFRESHED_NOTE;
  if (hasProposal) {
    return {
      title: 'Proposed Schedule',
      note: '',
      refreshNote,
      showSwitch: true,
      defaultMode: 'proposed',
      noPlans: false,
    };
  }
  const count = Number(planCount) || 0;
  return {
    title: 'In Planning Center',
    note: PCO_NOTE,
    refreshNote,
    showSwitch: false,
    defaultMode: 'pco',
    noPlans: count === 0,
  };
}

// Build the one shared table model for both modes ("proposed" and "pco").
// Columns are the month's plans in date order (several service times stay on one
// column). Rows are positions. Cells hold [{ name, status }].
// - ignoreAv: the folder setting. showAv: the quick "Show AV positions" toggle.
//   When showAv is off, AV rows and AV people are hidden in both modes.
// - When ignoreAv is on and showAv is on (peek), AV rows in the proposed table
//   are filled from Planning Center and marked read-only: the build never
//   proposes AV positions for an ignore-AV folder.
export function scheduleTableModel(options = {}) {
  const mode = options.mode === 'pco' ? 'pco' : 'proposed';
  const ignoreAv = !!options.ignoreAv;
  const showAv = options.showAv !== false;
  const hideAv = !showAv;
  const positionCategories = options.positionCategories || {};
  const positionOrder = (Array.isArray(options.positionOrder) ? options.positionOrder : [])
    .map(collapse)
    .filter(Boolean);
  const plans = plansForMonth(options.plans || [], options.month || '');
  const pco = new Map();
  for (const plan of plans) pco.set(String(plan.id || ''), pcoSections(plan, hideAv, positionCategories));
  const columns = plans.map((plan) => ({
    key: String(plan.id || ''),
    date: String(plan.date || ''),
    label: dateParts(plan.date).label,
    title: plan.title || '',
    times: plan.times || [],
  }));

  if (mode === 'pco') {
    const present = new Set();
    for (const byPosition of pco.values()) for (const pos of byPosition.keys()) present.add(pos);
    const ordered = positionOrder.filter((p) => present.has(p) && !(hideAv && isAvCategory(p, positionCategories)));
    const extras = [...present]
      .filter((p) => !ordered.includes(p) && !(hideAv && isAvCategory(p, positionCategories)))
      .sort((a, b) => a.localeCompare(b));
    const positions = [...ordered, ...extras];
    const cells = {};
    for (const col of columns) {
      cells[col.key] = {};
      for (const pos of positions) cells[col.key][pos] = (pco.get(col.key) || new Map()).get(pos) || [];
    }
    return {
      mode,
      columns,
      positions,
      cells,
      readOnly: true,
      readOnlyPositions: [],
      hideAv,
      ignoreAv,
      noPlans: !plans.length,
      empty: !plans.length,
    };
  }

  const rows = Array.isArray(options.rows) ? options.rows : [];
  const proposedColumns = rows.map((r) => ({
    key: String(r.key),
    date: r.date,
    label: r.label || dateParts(r.date).label,
    title: r.title || '',
    times: r.times || [],
  }));
  const schedule = options.schedule || {};
  const base = positionOrder.filter((p) => !(hideAv && isAvCategory(p, positionCategories)));
  // AV rows for glance-only review: only when the folder ignores AV and the
  // quick toggle is on. Their cells come from Planning Center, read-only.
  let avRows = [];
  if (ignoreAv && showAv) {
    const candidates = [];
    const add = (p) => {
      const name = collapse(p);
      if (name && isAvCategory(name, positionCategories) && !candidates.includes(name)) candidates.push(name);
    };
    for (const p of Array.isArray(options.allPositions) ? options.allPositions : []) add(p);
    for (const byPosition of pco.values()) for (const pos of byPosition.keys()) add(pos);
    avRows = candidates;
  }
  const positions = [];
  for (const p of [...base, ...avRows]) if (!positions.includes(p)) positions.push(p);
  const readOnlyPositions = avRows.slice();
  const cells = {};
  for (const col of proposedColumns) {
    cells[col.key] = {};
    for (const pos of positions) {
      if (readOnlyPositions.includes(pos)) {
        cells[col.key][pos] = (pco.get(col.key) || new Map()).get(pos) || [];
      } else {
        const names = (schedule[col.key] && schedule[col.key][pos]) || [];
        cells[col.key][pos] = names.filter(Boolean).map((name) => ({ name, status: '' }));
      }
    }
  }
  return {
    mode,
    columns: proposedColumns,
    positions,
    cells,
    readOnly: false,
    readOnlyPositions,
    hideAv,
    ignoreAv,
    noPlans: false,
    empty: !proposedColumns.length,
  };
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

// ---------- Push to Planning Center ----------

// Campus name for a folder row: admin override, then Planning Center campus,
// then the top folder path segment, then the service type name prefix.
// Same rule as the push-pco function core, so both sides agree.
export function folderCampusLabel(folder) {
  if (!folder) return '';
  const override = collapse(folder.campus);
  if (override) return override;
  const pco = collapse(folder.pco_campus);
  if (pco) return pco;
  const path = collapse(folder.folder_path);
  if (path) {
    const first = collapse(path.split('/')[0]);
    if (first) return first;
  }
  const name = collapse(folder.name);
  if (!name) return '';
  const firstSpace = name.indexOf(' ');
  if (firstSpace === -1) return name;
  const prefix = name.slice(0, firstSpace);
  return /^[a-z][a-z.'-]+$/i.test(prefix) ? prefix : name;
}

// Only the leader's home campus can be pushed, and only by an editor who can
// edit this folder. Returns { allowed, code, message, campus }.
export function pushGuard(allow, folderId, folders = []) {
  const list = Array.isArray(folders) ? folders : [];
  if (!allow || !allow.active || allow.role !== 'editor') {
    return { allowed: false, code: 'forbidden', message: PUSH_FORBIDDEN_MESSAGE, campus: '' };
  }
  if (!canRunBuild(allow, folderId, list)) {
    return { allowed: false, code: 'forbidden', message: PUSH_FORBIDDEN_MESSAGE, campus: '' };
  }
  const ids = Array.isArray(allow.folders) ? allow.folders : [];
  const visible = allow.is_admin ? list : list.filter((f) => f && ids.includes(f.id));
  const homeId = allow.home_folder && visible.some((f) => f && f.id === allow.home_folder)
    ? allow.home_folder
    : (((visible.find((f) => f && f.enabled) || visible[0]) || {}).id || '');
  const homeRow = visible.find((f) => f && f.id === homeId) || null;
  const folder = list.find((f) => f && f.id === folderId) || null;
  const homeCampus = collapse(folderCampusLabel(homeRow)).toLowerCase();
  const targetCampus = collapse(folderCampusLabel(folder)).toLowerCase();
  if (!homeCampus || !targetCampus || homeCampus !== targetCampus) {
    return { allowed: false, code: 'wrong_campus', message: PUSH_WRONG_CAMPUS_MESSAGE, campus: collapse(folderCampusLabel(homeRow)) };
  }
  return { allowed: true, code: '', message: '', campus: collapse(folderCampusLabel(folder)) };
}

// Refuse a push for any month before the current month in the church time
// zone (America/New_York). Same rule as the push-pco function core.
export function pushMonthGuard(month, now = new Date()) {
  if (isPastMonth(month, now)) {
    return { allowed: false, code: 'past_month', message: PUSH_PAST_MONTH_MESSAGE };
  }
  return { allowed: true, code: '', message: '' };
}

// Plain warning shown next to the month picker when the chosen month is past.
// Shows the year in words so a wrong year is easy to spot.
export function monthPastWarning(month, now = new Date()) {
  if (!isPastMonth(month, now)) return '';
  return `You picked ${monthLabel(month)}, which is in the past. ${MONTH_PAST_WARNING_TAIL}`;
}

// One entry per person slot in a proposal, in plan date order. Shadow
// positions and blank names are left out. Same rule as the push-pco core.
export function proposalAssignments(proposal, scheduleOverride) {
  const rows = Array.isArray(proposal && proposal.rows) ? proposal.rows : [];
  const schedule = scheduleOverride != null
    ? scheduleOverride
    : ((proposal && proposal.schedule && typeof proposal.schedule === 'object') ? proposal.schedule : {});
  const out = [];
  for (const row of rows) {
    const planId = String((row && (row.planId || row.id || row.key)) || '').trim();
    const key = String((row && (row.key || row.planId || row.id)) || '').trim();
    if (!planId || !key) continue;
    const slots = (schedule && schedule[key]) || {};
    for (const [position, raw] of Object.entries(slots)) {
      const pos = collapse(position);
      if (!pos || isShadowPosition(pos)) continue;
      const names = Array.isArray(raw) ? raw : [];
      for (const n of names) {
        const name = collapse(n);
        if (!name) continue;
        out.push({ planId, date: String((row && row.date) || ''), key, position: pos, name });
      }
    }
  }
  return out;
}

// Counts for the push confirmation: people slots and plans that get someone.
export function pushCounts(proposal, scheduleOverride) {
  const list = proposalAssignments(proposal, scheduleOverride);
  return { people: list.length, plans: new Set(list.map((a) => a.planId)).size };
}

// Confirmation text before a push. Example:
// "Push 24 people to 3 home campus plans? Requests will still need to go out from Planning Center."
export function pushConfirmMessage({ people, plans, campus } = {}) {
  const p = Math.max(0, Number(people) || 0);
  const n = Math.max(0, Number(plans) || 0);
  const c = collapse(campus) || 'home campus';
  return `Push ${p} ${p === 1 ? 'person' : 'people'} to ${n} ${c} ${n === 1 ? 'plan' : 'plans'}? Requests will still need to go out from Planning Center.`;
}

// Every person in the proposal with their plan date, grouped by plan in plan
// order. Used by the confirm popup so the leader sees every name and date.
export function pushConfirmGroups(proposal, scheduleOverride) {
  const list = proposalAssignments(proposal, scheduleOverride);
  const rows = Array.isArray(proposal && proposal.rows) ? proposal.rows : [];
  const metaByKey = new Map();
  for (const r of rows) {
    const planId = String((r && (r.planId || r.id || r.key)) || '').trim();
    const key = String((r && (r.key || r.planId || r.id)) || '').trim();
    const date = String((r && r.date) || '');
    const label = collapse(r && r.label) || (date ? dateParts(date).label : key);
    if (key) metaByKey.set(key, { date, label });
    if (planId) metaByKey.set(planId, { date, label });
  }
  const groups = [];
  const byPlan = new Map();
  for (const a of list) {
    const meta = metaByKey.get(a.key) || metaByKey.get(a.planId) || { date: a.date, label: a.date ? dateParts(a.date).label : a.planId };
    if (!byPlan.has(a.planId)) {
      const g = { planId: a.planId, date: meta.date, label: meta.label, people: [] };
      byPlan.set(a.planId, g);
      groups.push(g);
    }
    byPlan.get(a.planId).people.push({ name: a.name, position: a.position });
  }
  return groups;
}

// Full confirm text before a push: the counts line, the Planning Center
// reminder, then every person with their plan date in a short list that reads
// well on a phone.
export function pushConfirmText({ people, plans, campus, groups } = {}) {
  const head = pushConfirmMessage({ people, plans, campus });
  const lines = [];
  for (const g of Array.isArray(groups) ? groups : []) {
    if (!g || !Array.isArray(g.people) || !g.people.length) continue;
    lines.push('');
    lines.push(String(g.label || g.date || g.planId || 'Plan'));
    for (const p of g.people) {
      lines.push(`- ${p.name}, ${p.position}`);
    }
  }
  return lines.length ? `${head}\n${lines.join('\n')}` : head;
}

// Plain summary after a push: added, already there, skipped.
export function pushSummaryMessage(added, already, skipped) {
  const a = Math.max(0, Number(added) || 0);
  const b = Math.max(0, Number(already) || 0);
  const s = Math.max(0, Number(skipped) || 0);
  return `Added ${a} ${a === 1 ? 'person' : 'people'}. ${b} already there. ${s} skipped.`;
}

// Confirm text before undo: says how many people the last push added, lists
// each one with their date and position, and says everyone else stays.
export function undoConfirmText(addedMembers = []) {
  const list = (Array.isArray(addedMembers) ? addedMembers : []).filter(Boolean);
  const n = list.length;
  const lines = [
    `Remove ${n} ${n === 1 ? 'person' : 'people'} that the last push added to Planning Center?`,
    'Only those people will be removed. Everyone else on each plan stays.',
  ];
  const byDate = new Map();
  for (const m of list) {
    const date = collapse(m.date);
    const label = date ? dateParts(date).label : 'Plan';
    if (!byDate.has(label)) byDate.set(label, []);
    byDate.get(label).push(m);
  }
  for (const [label, items] of byDate) {
    lines.push('');
    lines.push(label);
    for (const m of items) {
      lines.push(`- ${collapse(m.name) || 'Person'}, ${collapse(m.position) || 'Team'}`);
    }
  }
  return lines.join('\n');
}

// Plain summary after undo: removed, already gone, skipped.
export function undoSummaryMessage(removed, alreadyGone, failed) {
  const r = Math.max(0, Number(removed) || 0);
  const g = Math.max(0, Number(alreadyGone) || 0);
  const f = Math.max(0, Number(failed) || 0);
  return `Removed ${r} ${r === 1 ? 'person' : 'people'} from Planning Center. ${g} already removed there. ${f} skipped.`;
}

// Map the undo response from push-pco to plain words and a short result.
export function undoStateView(resp) {
  const failed = Array.isArray(resp && resp.failed) ? resp.failed.filter(Boolean) : [];
  if (!resp || resp.not_deployed || resp.code === 'not_set_up') {
    return { ok: false, message: PUSH_NOT_SETUP_MESSAGE, removed: 0, alreadyGone: 0, failed, cleared: false };
  }
  const removed = Math.max(0, Number(resp.removed) || 0);
  const alreadyGone = Math.max(0, Number(resp.already_gone) || 0);
  const cleared = !!resp.cleared;
  if (!resp.ok) {
    let message = UNDO_FAILED_MESSAGE;
    if (resp.code === 'forbidden') message = PUSH_FORBIDDEN_MESSAGE;
    else if (resp.code === 'wrong_campus') message = PUSH_WRONG_CAMPUS_MESSAGE;
    else if (resp.code === 'nothing_to_undo') message = UNDO_NOTHING_MESSAGE;
    else if (resp.code === 'write_forbidden') message = PUSH_WRITE_REFUSED_MESSAGE;
    return { ok: false, message, removed, alreadyGone, failed, cleared };
  }
  return { ok: true, message: undoSummaryMessage(removed, alreadyGone, failed.length), removed, alreadyGone, failed, cleared };
}

// Map the push-pco function response to plain words and a short result.
export function pushStateView(resp) {
  const failed = Array.isArray(resp && resp.failed) ? resp.failed.filter(Boolean) : [];
  const rawMembers = resp && Array.isArray(resp.added_members)
    ? resp.added_members
    : (resp && resp.push_summary && Array.isArray(resp.push_summary.added_members) ? resp.push_summary.added_members : []);
  const addedMembers = rawMembers.filter(Boolean);
  if (!resp || resp.not_deployed || resp.code === 'not_set_up') {
    return { ok: false, message: PUSH_NOT_SETUP_MESSAGE, added: 0, already: 0, failed, addedMembers, pushedAt: '' };
  }
  const added = Math.max(0, Number(resp.added) || 0);
  const already = Math.max(0, Number(resp.already) || 0);
  const pushedAt = String(resp.pushed_at || '');
  if (!resp.ok) {
    let message = PUSH_FAILED_MESSAGE;
    if (resp.code === 'forbidden') message = PUSH_FORBIDDEN_MESSAGE;
    else if (resp.code === 'wrong_campus') message = PUSH_WRONG_CAMPUS_MESSAGE;
    else if (resp.code === 'no_proposal') message = PUSH_NO_PROPOSAL_MESSAGE;
    else if (resp.code === 'empty') message = PUSH_EMPTY_MESSAGE;
    else if (resp.code === 'write_forbidden') message = PUSH_WRITE_REFUSED_MESSAGE;
    else if (resp.code === 'past_month') message = PUSH_PAST_MONTH_MESSAGE;
    return { ok: false, message, added, already, failed, addedMembers, pushedAt };
  }
  return { ok: true, message: pushSummaryMessage(added, already, failed.length), added, already, failed, addedMembers, pushedAt };
}
