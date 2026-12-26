// Grace Church Worship Scheduler - browser app (static page, no build step).
// Reads schedules, rules, roster and allowlist from Supabase after Google
// sign-in. All access checks are enforced by Supabase row level security.

import { CONFIG } from './config.js';
import { SupabaseClient } from './supabase.js';
import {
  hydrateContext,
  checkSchedule,
  scheduleToText,
} from '../engine/engine.js';
import { localTime, monthLabel, parseMonth, defaultScheduleMonth, currentMonth, isPastMonth } from '../engine/dates.js';
import {
  FREQUENCIES,
  PAIR_RULES,
  POSITION_RULES,
  REPLACEMENT_WHEN,
  PREFERENCE_CHOICES,
  DEFAULT_FREQUENCY,
  frequencyLabel,
  pairRuleLabel,
  positionRuleLabel,
} from '../engine/rules-format.js';
import {
  emptyRules,
  validateRules,
  diffRules,
  migrateRules,
} from '../engine/rules.js';
import {
  buildFolderTree,
  flattenFolderTree,
  treeSelectGroups,
  findFolderNode,
  folderNodeSelectionState,
  toggleFolderNodeSelection,
  folderCampus,
} from '../engine/campus.js';
import {
  NO_PLANS_MESSAGE,
  RUN_FAILED_MESSAGE,
  RUN_FORBIDDEN_MESSAGE,
  LOADING_PLANS_MESSAGE,
  UPDATING_PLANS_MESSAGE,
  PLANS_FETCH_FAILED_MESSAGE,
  PLANS_BUSY_MESSAGE,
  PUSH_EMPTY_MESSAGE,
  PUSH_PAST_MONTH_MESSAGE,
  PAST_MONTH_PICK_MESSAGE,
  UNDO_NOTHING_MESSAGE,
  UNDO_FAILED_MESSAGE,
  pushGuard,
  pushMonthGuard,
  monthPastWarning,
  pushConfirmGroups,
  pushConfirmText,
  undoConfirmText,
  undoStateView,
  pushConfirmMessage,
  pushCounts,
  pushStateView,
  PLAN_PREFETCH_MAX_IN_FLIGHT,
  needsPlanRefresh,
  planLoadState,
  planPrefetchTargets,
  planRefreshResult,
  AV_HIDDEN_NOTE,
  plansForMonth,
  plansFromProposal,
  scheduleBoxState,
  scheduleTableModel,
  canRunBuild,
  runGuard,
  runStateView,
} from '../engine/schedule-view.js';
import { buildAiPrompt } from '../engine/ai-prompt.js';
import {
  POSITION_CATEGORIES,
  effectivePositionCategories,
  normalizeCategory,
  positionsFromPlans,
} from '../engine/categories.js';
import { teamPeople, splitRulePeople, searchPeople, teamNote } from '../engine/rules-view.js';
import {
  ACTION_MAYBE_FINISHED_MESSAGE,
  ACTION_STILL_WORKING_NOTE,
  baselineFromRow,
  busyMessage,
  busyNote,
  clearRunningAction,
  createActionRecord,
  readRunningAction,
  recoveryDecision,
  recoveredRunView,
  writeRunningAction,
} from '../engine/action-overlay.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = (s) => encodeURIComponent(String(s));
const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
const uniq = (list) => {
  const out = [];
  for (const x of list) if (x && !out.includes(x)) out.push(x);
  return out;
};

const state = {
  api: null,
  email: '',
  allow: null,
  allFolders: [],
  folder: null,
  month: '',
  tab: 'schedule',
  shellBound: false,
  sched: null,
  rulesView: null,
  history: null,
  access: null,
  pcoPeople: null,
  planMonth: null,
  planFetchKey: '',
  planLoadingKey: '',
  planUpdatingKey: '',
  planErrorKey: '',
  planErrorDetail: '',
  prefetchQueue: [],
  prefetchSeen: new Set(),
  prefetchActive: 0,
  prefetchGen: 0,
  scheduleHistory: [],
  run: null,
  runToken: 0,
  schedMode: 'proposed',
  schedViewKey: '',
  showAv: true,
  positionCategories: {},
  pushKey: '',
  pushResult: null,
  busy: null,
  recovering: false,
};

let toastTimer = null;
function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (kind === 'bad' ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}

// ---------- Busy mask and saved running action ----------

let overlayTimer = null;
function overlayStorage() {
  try { return window.localStorage; } catch (e) { return null; }
}

// Show the full-page mask at once. kind is busy, done, error or info.
function showOverlay({ kind = 'busy', message = '', note = '', closable = false, autoHide = 0 } = {}) {
  const el = $('#busyOverlay');
  if (!el) return;
  clearTimeout(overlayTimer);
  el.className = 'busy-overlay' + (kind === 'busy' ? '' : ` ${kind}`);
  el.setAttribute('aria-hidden', 'false');
  const text = $('#busyText');
  if (text) text.textContent = message;
  const noteEl = $('#busyNote');
  if (noteEl) {
    noteEl.textContent = note || '';
    noteEl.classList.toggle('hidden', !note);
  }
  const close = $('#busyClose');
  if (close) {
    close.classList.toggle('hidden', !closable);
    close.onclick = closable ? () => hideOverlay() : null;
  }
  if (autoHide > 0) overlayTimer = setTimeout(() => hideOverlay(), autoHide);
}

function hideOverlay() {
  clearTimeout(overlayTimer);
  const el = $('#busyOverlay');
  if (!el) return;
  el.className = 'busy-overlay hidden';
  el.setAttribute('aria-hidden', 'true');
}

function showBusyOverlay(record, options = {}) {
  const message = options.message || busyMessage(record.action, { phase: record.phase, people: record.people, recover: !!options.recovering });
  const note = options.note != null ? options.note : busyNote(record.action, { phase: record.phase, recover: !!options.recovering });
  showOverlay({ kind: 'busy', message, note });
}

// A clear finish or error message after the action ends. Errors and the
// "may have finished" note wait for the leader to close them; a normal finish
// fades away by itself.
function showFinishOverlay(message, kind = 'done') {
  if (kind === 'error') {
    showOverlay({ kind: 'error', message, note: 'Read the message on the page, then try again.', closable: true, autoHide: 8000 });
  } else if (kind === 'info') {
    showOverlay({ kind: 'info', message, note: 'Check the proposal before you try again.', closable: true });
  } else {
    showOverlay({ kind: 'done', message, autoHide: 1700 });
  }
}

// Save the running flag before a request goes out, and update it as the step changes.
function putBusy(record) {
  if (!record) return;
  state.busy = record;
  writeRunningAction(overlayStorage(), record);
  showBusyOverlay(record);
}

function replaceBusy(patch) {
  if (!state.busy) return;
  state.busy = { ...state.busy, ...patch };
  writeRunningAction(overlayStorage(), state.busy);
  showBusyOverlay(state.busy);
}

function clearBusy() {
  state.busy = null;
  clearRunningAction(overlayStorage());
}

function gate(html) {
  $('#gateCard').innerHTML = html;
  $('#gate').classList.remove('hidden');
  $('#app').classList.add('hidden');
}
function showApp() {
  $('#gate').classList.add('hidden');
  $('#app').classList.remove('hidden');
}
function wireGate() {
  const si = $('#gateSignIn');
  if (si) si.onclick = () => state.api.signInWithGoogle();
  const so = $('#gateSignOut');
  if (so) so.onclick = async () => { stopPlanPrefetch(); await state.api.signOut(); location.reload(); };
  const rt = $('#gateRetry');
  if (rt) rt.onclick = () => location.reload();
}
function signInHtml(errorMsg) {
  return `
    <h1>Grace Church Worship Scheduler</h1>
    <p>Sign in with your Google account. Access is limited to leaders on the allowlist.</p>
    <div class="g-actions"><button class="btn" id="gateSignIn" type="button">Sign in with Google</button></div>
    ${errorMsg ? `<div class="err" role="alert">${esc(errorMsg)}</div>` : ''}`;
}
function notAllowedHtml() {
  return `
    <h1>Not on the allowlist</h1>
    <p>This Google account (<strong>${esc(state.email)}</strong>) is not allowed to see any folders yet. Ask Will Vaughan to add your email to the allowlist and give you a folder.</p>
    <div class="g-actions"><button class="btn secondary" id="gateSignOut" type="button">Sign out</button></div>`;
}
function setupHtml() {
  return `
    <h1>Setup needed</h1>
    <div class="setup">
      <p>This page is not set up yet. Ask your admin to finish setup.</p>
    </div>`;
}

// ---------- Access helpers ----------

function allowedFolders() {
  if (!state.allow) return [];
  const all = state.allFolders || [];
  return state.allow.is_admin ? all : all.filter((f) => (state.allow.folders || []).includes(f.id));
}
function homeFolderId() {
  const allowed = allowedFolders();
  if (!allowed.length) return '';
  const home = state.allow && state.allow.home_folder;
  if (home && allowed.some((f) => f.id === home)) return home;
  const enabled = allowed.find((f) => f.enabled);
  return (enabled || allowed[0]).id;
}
function visibleFolders() {
  const allowed = allowedFolders();
  return allowed.filter((f) => f.enabled || f.id === homeFolderId() || (state.folder && f.id === state.folder.id));
}
function canEdit() {
  if (!state.allow || !state.folder) return false;
  if (state.allow.role !== 'editor') return false;
  return state.allow.is_admin || state.folder.id === homeFolderId();
}

// ---------- Shell ----------

function renderHeader() {
  const folders = visibleFolders();
  const sel = $('#folderSelect');
  const tree = buildFolderTree(folders);
  const groups = treeSelectGroups(tree, { suffix: (f) => (f.enabled ? '' : ' (not enabled)') });
  sel.innerHTML = groups
    .map((group) => `<optgroup label="${esc(group.label)}">${group.options
      .map((o) => `<option value="${esc(o.value)}" ${state.folder && o.value === state.folder.id ? 'selected' : ''}>${esc(o.label)}</option>`)
      .join('')}</optgroup>`)
    .join('');
  const home = homeFolderId();
  const roleText = state.allow.role === 'editor' ? 'editor' : 'viewer';
  const folderNote = state.folder
    ? state.folder.id === home || state.allow.is_admin
      ? canEdit() ? 'can edit' : 'read-only'
      : 'read-only (viewing another folder)'
    : '';
  $('#userLine').textContent = `${state.email} · ${roleText}${state.allow.is_admin ? ' · admin' : ''}${folderNote ? ' · ' + folderNote : ''}`;
  $('#accessTab').classList.toggle('hidden', !state.allow.is_admin);
}

function initShell() {
  if (!state.shellBound) {
    state.shellBound = true;
    $('#folderSelect').addEventListener('change', async (e) => {
      const f = allowedFolders().find((x) => x.id === e.target.value);
      if (!f) return;
      state.folder = f;
      renderHeader();
      await showTab();
    });
    $('#tabs').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      state.tab = btn.dataset.tab;
      await showTab();
    });
    $('#signOutBtn').addEventListener('click', async () => {
      stopPlanPrefetch();
      await state.api.signOut();
      location.reload();
    });
    const main = $('#main');
    main.addEventListener('click', onClick);
    main.addEventListener('change', onChange);
    main.addEventListener('input', onInput);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') recoverRunningAction();
    });
    window.addEventListener('pageshow', () => recoverRunningAction());
  }
  renderHeader();
}

async function showTab() {
  if (!state.allow || !state.folder) return;
  if (!['schedule', 'rules', 'history', 'access'].includes(state.tab)) state.tab = 'schedule';
  if (state.tab === 'access' && !state.allow.is_admin) state.tab = 'schedule';
  $$('#tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  renderHeader();
  try {
    if (state.tab === 'schedule') await loadSchedule();
    else if (state.tab === 'rules') await loadRules();
    else if (state.tab === 'history') await loadHistory();
    else if (state.tab === 'access') await loadAccess();
  } catch (err) {
    $('#main').innerHTML = errorCard(err);
  }
}

function errorCard(err) {
  const msg = String((err && err.message) || '');
  const m = /Request failed \((\d+)\)(?: on ([a-z_]+))?/.exec(msg);
  const status = m ? Number(m[1]) : 0;
  const table = m && m[2] ? m[2] : '';
  let text = 'Could not load this page. Try again in a minute.';
  if (status === 401 || status === 403) text = 'Could not load this page. Your sign-in is no longer valid. Sign in again, then try again.';
  else if (status >= 500) text = 'Could not load this page. The service did not answer. Try again in a minute.';
  const detail = status
    ? `${table ? `Failed while loading ${table}` : 'Load failed'} (code ${status}).`
    : '';
  return `<div class="card"><div class="banner bad">${esc(text)}${detail ? `<div class="small" style="margin-top:4px">${esc(detail)}</div>` : ''}</div></div>`;
}
function readOnlyBanner() {
  if (canEdit()) return '';
  return `<div class="banner info">You are viewing <strong>${esc(state.folder.name)}</strong> read-only. ${state.allow && state.allow.role === 'editor' ? 'Your home folder is editable; switch to it to make changes.' : 'Your allowlist role is viewer.'}</div>`;
}

// ---------- Schedule tab ----------

const SCHED_EMPTY = () => ({ row: null, rulesRow: null, folder: state.folder });

async function loadSchedule() {
  const folder = state.folder;
  const month = state.month;
  $('#main').innerHTML = '<div class="card"><p class="muted">Loading schedule…</p></div>';
  let schedRows, ruleRows, folderRows, planRows, historyRows, categoryRows;
  try {
    [schedRows, ruleRows, folderRows, planRows, historyRows, categoryRows] = await Promise.all([
      state.api.select('schedules', `folder_id=eq.${enc(folder.id)}&month=eq.${enc(month)}&select=*`),
      state.api.select('rules', `folder_id=eq.${enc(folder.id)}&select=*`),
      state.api.select('service_types', `id=eq.${enc(folder.id)}&select=*`),
      state.api.select('schedule_plans', `folder_id=eq.${enc(folder.id)}&month=eq.${enc(month)}&select=*`).catch(() => []),
      state.api.select('schedule_history', `folder_id=eq.${enc(folder.id)}&month=eq.${enc(month)}&select=*&order=saved_at.desc,id.desc&limit=10`).catch(() => []),
      state.api.select('position_categories', `folder_id=eq.${enc(folder.id)}&select=*`).catch(() => []),
    ]);
  } catch (err) {
    // A real failure to load the visible month: show a clear, specific error.
    console.error('schedule load failed', err);
    state.sched = null;
    $('#main').innerHTML = errorCard(err);
    return;
  }
  if (folderRows && folderRows[0]) Object.assign(folder, folderRows[0]);
  const viewKey = `${folder.id}|${month}`;
  if (state.schedViewKey !== viewKey) {
    state.schedViewKey = viewKey;
    state.schedMode = 'proposed';
    state.showAv = !folder.ignore_av;
  }
  const row = schedRows && schedRows[0] ? schedRows[0] : null;
  const rulesRow = ruleRows && ruleRows[0] ? ruleRows[0] : null;
  const planMonth = planRows && planRows[0] ? planRows[0] : null;
  // Position categories for this folder: saved values win, then guesses from
  // Planning Center teams and clear names. Used by the table and live checks.
  const savedCategories = categoryRows && categoryRows[0] ? categoryRows[0].categories || {} : {};
  const categoryInfo = effectivePositionCategories({
    positions: uniq([
      ...(folder.positions || []),
      ...((rulesRow && rulesRow.rules && rulesRow.rules.positions) || []),
    ]),
    planPositions: planMonth ? positionsFromPlans(planMonth.plans) : [],
    positionTeams: folder.position_teams || {},
    saved: savedCategories,
  });
  state.positionCategories = categoryInfo.categories;
  state.planMonth = planMonth;
  state.scheduleHistory = historyRows || [];
  // Fetch live Planning Center plans when the month is missing or stale.
  // A saved stale row shows right away with a small "Updating..." hint; a
  // missing row shows the loading message. One guard per folder and month;
  // never builds a proposal. A refresh problem is only an inline hint: it
  // must never break the page.
  try {
    const planKey = `${folder.id}|${month}`;
    if (state.planLoadingKey !== planKey) state.planLoadingKey = '';
    if (state.planUpdatingKey !== planKey) state.planUpdatingKey = '';
    const planState = planLoadState(planMonth, Date.now());
    if (needsPlanRefresh(planMonth, Date.now()) && state.planFetchKey !== planKey) {
      state.planFetchKey = planKey;
      state.prefetchSeen.add(planKey);
      state.planErrorKey = '';
      state.planErrorDetail = '';
      if (planState.loading) state.planLoadingKey = planKey;
      else state.planUpdatingKey = planKey;
      setTimeout(() => { fetchMonthPlans(folder, month, planKey); }, 0);
    }
  } catch (err) {
    console.error('plan refresh could not start', err);
  }
  const runKey = `${folder.id}|${month}`;
  if (state.run && state.run.key !== runKey && state.run.phase === 'building') state.runToken = (state.runToken || 0) + 1;
  if (!row) {
    state.sched = { ...SCHED_EMPTY(), planMonth, scheduleHistory: state.scheduleHistory };
    renderSchedule();
    return;
  }
  const data = row.data || {};
  const rules = rulesRow ? rulesRow.rules : data.rules || emptyRules(folder, { positions: folder.positions || [] });
  const ctx = hydrateContext(data, rules, { ignoreAv: !!folder.ignore_av, positionCategories: state.positionCategories });
  const schedule = clone(row.manual_edits || data.schedule || {});
  const checked = checkSchedule(schedule, ctx);
  state.sched = { row, rulesRow, folder, data, rules, ctx, schedule, checked, dirty: false, planMonth, scheduleHistory: state.scheduleHistory };
  renderSchedule();
}

function candidateNamesFor(ctx, pos, current) {
  const names = (ctx.people || []).filter((n) => (ctx.personPositions?.[n] || []).includes(pos));
  if (current && !names.includes(current)) names.push(current);
  names.sort((a, b) => a.localeCompare(b));
  return names;
}

async function callMonthPlans(payload) {
  try {
    await state.api.ensureSession();
  } catch (e) {}
  const token = (state.api.session && state.api.session.access_token) || '';
  let res;
  try {
    res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/month-plans`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CONFIG.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    return { ok: false, not_deployed: true };
  }
  if (res.status === 404) return { ok: false, not_deployed: true };
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!data || typeof data !== 'object') return { ok: false, detail: `http_${res.status}` };
  return data;
}

// Load the month's plans from Planning Center through the month-plans Edge
// Function. Updates the box in place; never creates or changes a proposal.
// Never throws: any failure stays a small inline hint.
async function fetchMonthPlans(folder, month, key) {
  let resp = null;
  try {
    resp = await callMonthPlans({ folderId: folder.id, month });
  } catch (err) {
    console.error('month-plans call failed', err);
    resp = { ok: false, not_deployed: true };
  }
  if (state.planFetchKey === key) state.planFetchKey = '';
  if (state.planLoadingKey === key) state.planLoadingKey = '';
  if (state.planUpdatingKey === key) state.planUpdatingKey = '';
  // The user may have moved to another folder or month while this ran. Never
  // clear or replace that month with the result of the old fetch.
  if (!state.folder || state.folder.id !== folder.id || state.month !== month) return;
  try {
    const result = planRefreshResult(resp, { folderId: folder.id, month });
    if (result.updated) {
      state.planMonth = result.planMonth;
      if (state.sched) state.sched.planMonth = result.planMonth;
      state.planErrorKey = '';
      state.planErrorDetail = '';
    } else if (result.error) {
      state.planErrorKey = key;
      state.planErrorDetail = result.busy ? 'busy' : (result.detail || 'failed');
    }
    // Missing function or network: keep whatever is saved and show no note.
    if (!(state.sched && state.sched.dirty)) renderSchedule();
  } catch (err) {
    console.error('plan refresh display failed', err);
  }
}

// ---------- Background plan prefetch ----------
// Quietly fills saved plans for nearby months and other folders. Prefetches
// never show loading hints, never create a proposal, and stop on sign out.

function prefetchCanRun() {
  return !!(state.folder && state.email);
}

function stopPlanPrefetch() {
  state.prefetchGen = (state.prefetchGen || 0) + 1;
  state.prefetchQueue = [];
  state.prefetchActive = 0;
}

function enqueuePlanPrefetch(targets) {
  if (!prefetchCanRun()) return;
  for (const t of targets || []) {
    const key = `${t.folderId}|${t.month}`;
    if (!t.folderId || !t.month || state.prefetchSeen.has(key)) continue;
    if (state.prefetchQueue.some((q) => q.folderId === t.folderId && q.month === t.month)) continue;
    state.prefetchQueue.push({ folderId: t.folderId, month: t.month });
  }
  pumpPlanPrefetch();
}

function pumpPlanPrefetch() {
  const gen = state.prefetchGen;
  const max = PLAN_PREFETCH_MAX_IN_FLIGHT || 2;
  while (state.prefetchActive < max && state.prefetchQueue.length) {
    if (!prefetchCanRun() || state.prefetchGen !== gen) {
      state.prefetchQueue = [];
      return;
    }
    const item = state.prefetchQueue.shift();
    const key = `${item.folderId}|${item.month}`;
    if (state.prefetchSeen.has(key) || state.planFetchKey === key) continue;
    state.prefetchSeen.add(key);
    state.prefetchActive += 1;
    runPlanPrefetch(item, gen)
      .catch(() => {})
      .finally(() => {
        if (state.prefetchGen !== gen) return;
        state.prefetchActive = Math.max(0, state.prefetchActive - 1);
        pumpPlanPrefetch();
      });
  }
}

async function runPlanPrefetch(item, gen) {
  if (!prefetchCanRun() || state.prefetchGen !== gen) return;
  let rows = [];
  try {
    rows = await state.api.select('schedule_plans', `folder_id=eq.${enc(item.folderId)}&month=eq.${enc(item.month)}&select=*`);
  } catch (e) {
    rows = [];
  }
  if (!prefetchCanRun() || state.prefetchGen !== gen) return;
  const row = rows && rows[0] ? rows[0] : null;
  if (!needsPlanRefresh(row, Date.now())) return;
  const key = `${item.folderId}|${item.month}`;
  if (state.planFetchKey === key) return;
  const resp = await callMonthPlans({ folderId: item.folderId, month: item.month });
  if (!prefetchCanRun() || state.prefetchGen !== gen) return;
  const result = planRefreshResult(resp, { folderId: item.folderId, month: item.month });
  if (!result.updated) return;
  // If the user is looking at this folder and month, update the box in place.
  // The visible loading state is never changed by a prefetch.
  if (state.folder && state.folder.id === item.folderId && state.month === item.month) {
    state.planMonth = result.planMonth;
    if (state.sched) state.sched.planMonth = result.planMonth;
    if (!(state.sched && state.sched.dirty)) renderSchedule();
  }
}

function queueInitialPlanPrefetch() {
  if (!prefetchCanRun()) return;
  const others = visibleFolders()
    .filter((f) => f.id !== state.folder.id)
    .map((f) => f.id);
  enqueuePlanPrefetch(planPrefetchTargets({ currentFolderId: state.folder.id, otherFolderIds: others, month: state.month }));
}

function queueNeighbourPlanPrefetch() {
  if (!prefetchCanRun()) return;
  const targets = planPrefetchTargets({ currentFolderId: state.folder.id, month: state.month }).filter(
    (t) => t.month !== state.month
  );
  enqueuePlanPrefetch(targets);
}

function hasProposalFor(s) {
  return !!(s && s.row && s.data && (s.data.rows || []).length);
}

function schedulePlanSource(s) {
  if (s && s.planMonth && Array.isArray(s.planMonth.plans)) return s.planMonth.plans;
  return s && s.data && s.data.rows ? plansFromProposal(s.data) : [];
}

function scheduleBoxView(s) {
  const hasProposal = hasProposalFor(s);
  const plans = schedulePlanSource(s);
  const planCount = plansForMonth(plans, state.month).length;
  const synced = !!(s && s.planMonth);
  const box = scheduleBoxState({ hasProposal, planCount, synced });
  const mode = hasProposal ? (state.schedMode === 'pco' ? 'pco' : 'proposed') : 'pco';
  return { hasProposal, plans, planCount, box, mode };
}

function scheduleModelFor(s, mode) {
  const rulePositions = (s && s.rules && s.rules.positions) || (s && s.rulesRow && s.rulesRow.rules && s.rulesRow.rules.positions) || [];
  const folderPositions = (state.folder && state.folder.positions) || [];
  const positionOrder = s && s.ctx && s.ctx.positions ? s.ctx.positions : uniq([...rulePositions, ...folderPositions]);
  return scheduleTableModel({
    mode,
    month: state.month,
    plans: schedulePlanSource(s),
    positionOrder,
    allPositions: uniq([...folderPositions, ...rulePositions]),
    rows: (s && s.data && s.data.rows) || [],
    schedule: (s && s.schedule) || {},
    ignoreAv: !!(state.folder && state.folder.ignore_av),
    showAv: !!state.showAv,
    positionCategories: state.positionCategories || {},
  });
}

// One table component for both modes: proposed (editable when allowed) and
// Planning Center (always read-only).
function scheduleTableHtml(model, s) {
  const ctx = s && s.ctx;
  const proposed = model.mode === 'proposed' && !!ctx;
  const editablePage = canEdit() && !model.readOnly;
  const readOnlyPositions = model.readOnlyPositions || [];
  let html = '<div class="table-wrap"><table class="sched"><thead><tr><th class="pos-col">Position</th>';
  for (const col of model.columns) {
    const times = (col.times || []).map((t) => localTime(t.startsAt || t.starts_at)).filter(Boolean).join(' & ');
    html += `<th><div class="row-date">${esc(col.label)}</div>${col.title ? `<div class="row-title">${esc(col.title)}</div>` : ''}${times ? `<div class="row-times">${esc(times)}</div>` : ''}</th>`;
  }
  html += '</tr></thead><tbody>';
  if (!model.positions.length) {
    html += `<tr><td colspan="${model.columns.length + 1}" class="muted">No positions to show.</td></tr>`;
  }
  for (const pos of model.positions) {
    const required = proposed ? (ctx.requiredPositions || []).includes(pos) : false;
    const optional = proposed && !required;
    const slots = (ctx && ctx.slotsPerPosition && ctx.slotsPerPosition[pos]) || 1;
    const cellEditable = editablePage && proposed && !readOnlyPositions.includes(pos);
    html += `<tr class="${optional ? 'optional' : ''}"><td class="pos">${esc(pos)}${optional ? '<div class="muted small">optional</div>' : ''}</td>`;
    for (const col of model.columns) {
      const entries = (model.cells[col.key] && model.cells[col.key][pos]) || [];
      html += '<td>';
      if (cellEditable) {
        for (let i = 0; i < slots; i++) {
          const val = (entries[i] && entries[i].name) || '';
          const candidates = candidateNamesFor(ctx, pos, val);
          const roster = new Set(ctx.rosterNames || []);
          html += `<select data-change="slot" data-row="${esc(col.key)}" data-pos="${esc(pos)}" data-slot="${i}" aria-label="${esc(pos)} ${esc(col.date)}">`;
          html += '<option value="">—</option>';
          for (const n of candidates) {
            html += `<option value="${esc(n)}" ${n === val ? 'selected' : ''}>${esc(n)}${roster.has(n) ? '' : ' (not on team)'}</option>`;
          }
          html += '</select>';
        }
      } else if (entries.length) {
        for (const e of entries) {
          html += `<div class="cell-name">${esc(e.name)}${e.status === 'unconfirmed' ? ' <span class="muted small">(not confirmed)</span>' : ''}</div>`;
        }
      } else {
        html += '<div class="cell-name muted">—</div>';
      }
      html += '</td>';
    }
    html += '</tr>';
  }
  html += '</tbody></table></div>';
  return html;
}

function violationsHtml(checked) {
  const list = (checked && checked.violations) || [];
  if (!list.length) return '<div class="ok-box">No rule violations or exceptions in this schedule.</div>';
  const groups = [
    ['critical', 'Critical — must fix', 'badge critical', 'alert critical'],
    ['attention', 'Attention — review', 'badge attention', 'alert'],
    ['note', 'Notes', 'badge note', 'alert'],
  ];
  let html = '';
  for (const [sev, title, badge, cls] of groups) {
    const items = list.filter((v) => v.severity === sev);
    if (!items.length) continue;
    html += `<div class="${cls}"><h4>${esc(title)} (${items.length})</h4><ul class="viol">`;
    for (const v of items) html += `<li><span class="${badge}">${esc(sev)}</span><strong>${esc(v.category)}:</strong> ${esc(v.message)}</li>`;
    html += '</ul></div>';
  }
  return html;
}

function workloadHtml(checked) {
  const rows = (checked && checked.workload) || [];
  if (!rows.length) return '<p class="muted">No workload to show.</p>';
  let html = '<div class="table-wrap"><table class="plain"><thead><tr><th>Person</th><th>Previous month</th><th>Proposed</th><th>Services</th><th>Positions</th></tr></thead><tbody>';
  for (const w of rows) {
    const heavy = w.services >= 3 && !['every_week', 'every_other_week'].includes(w.frequency) && w.frequency !== 'never';
    html += `<tr class="${w.proposed === 0 ? 'zero' : ''} ${heavy ? 'heavy' : ''}"><td>${esc(w.person)}</td><td class="num">${w.previous || 0}</td><td class="num prop">${w.proposed || 0}</td><td class="num">${w.services || 0}</td><td>${esc(w.positions || '—')}</td></tr>`;
  }
  html += '</tbody></table></div>';
  return html;
}

function recommendationHtml(s) {
  const rec = (s.checked && s.checked.recommendation) || { points: [] };
  let html = '<ul>' + rec.points.map((p) => `<li>${esc(p)}</li>`).join('') + '</ul>';
  const notes = (s.data.context && s.data.context.notes) || [];
  if (notes.length) {
    html += '<h3>Data notes</h3><ul>' + notes.map((n) => `<li>${esc(n)}</li>`).join('') + '</ul>';
  }
  return html;
}

function scheduleControlsHtml() {
  const editable = canEdit();
  const running = !!(state.run && state.run.phase === 'building' && state.run.key === `${state.folder.id}|${state.month}`);
  const busy = running || !!state.busy;
  const chosen = monthLabel(state.month);
  const pastWarning = monthPastWarning(state.month);
  const minMonth = currentMonth();
  return `<section class="card">
      <h2>${esc(state.folder.name)} — ${esc(chosen)}</h2>
      <div class="toolbar sched-controls">
        <label class="picker"><span>Month</span><input type="month" id="monthInput" value="${esc(state.month)}" min="${esc(minMonth)}" data-change="schedule-month" aria-label="Month"></label>
        <strong class="month-chosen" id="monthChosen" aria-live="polite">${esc(chosen)}</strong>
        ${editable ? `<button class="btn" type="button" id="runBtn" data-action="run-schedule" ${busy ? 'disabled' : ''}>${running ? 'Building…' : 'Run'}</button>` : ''}
        <span class="run-status" id="runStatus" role="status"></span>
      </div>
      ${pastWarning ? `<p class="banner bad month-past" id="monthPastWarning" role="status" style="margin:0 0 8px">${esc(pastWarning)}</p>` : ''}
      <p class="hint" style="margin:0">${editable
        ? 'Press Run to build a fresh proposal from current Planning Center plans, blockouts, other assignments and this folder\'s rules. A run replaces the proposal; saved changes are kept under Previous versions.'
        : 'A leader with edit access for this folder can build a new proposal.'}</p>
    </section>`;
}

function scheduleSwitchHtml(mode) {
  return `<div class="seg-switch" role="group" aria-label="Schedule view">
      <button type="button" class="seg-btn${mode === 'proposed' ? ' active' : ''}" data-action="sched-mode" data-mode="proposed" aria-pressed="${mode === 'proposed' ? 'true' : 'false'}">Proposed</button>
      <button type="button" class="seg-btn${mode === 'pco' ? ' active' : ''}" data-action="sched-mode" data-mode="pco" aria-pressed="${mode === 'pco' ? 'true' : 'false'}">In Planning Center</button>
    </div>`;
}

function avToggleHtml() {
  const ignoreAv = !!(state.folder && state.folder.ignore_av);
  let note = '';
  if (!state.showAv) note = ignoreAv ? AV_HIDDEN_NOTE : 'AV positions hidden.';
  else if (ignoreAv) note = 'AV positions shown for review only. The build ignores AV positions for this folder.';
  return `<div class="av-bar">
      <label class="checkbox-line"><input type="checkbox" data-change="show-av" ${state.showAv ? 'checked' : ''}> Show AV positions</label>
      <span class="hint av-note" id="avNote">${esc(note)}</span>
    </div>`;
}

// The table area inside the one schedule box: mode switch, AV toggle, table and
// (in Proposed mode) the save/copy controls.
function scheduleTableViewHtml(s, view) {
  const { box, mode } = view;
  const model = scheduleModelFor(s, mode);
  const editable = canEdit();
  let html = '';
  if (box.showSwitch) html += scheduleSwitchHtml(mode);
  html += avToggleHtml();
  if (model.noPlans) {
    html += `<div class="banner info">${esc(NO_PLANS_MESSAGE)}</div>`;
    return html;
  }
  if (mode === 'pco') {
    html += '<p class="hint">This is what Planning Center already has for this month. It is read-only.</p>';
    html += `<div id="scheduleTableBox">${scheduleTableHtml(model, s)}</div>`;
    return html;
  }
  const key = `${state.folder.id}|${state.month}`;
  const pushing = state.pushKey === key;
  const locked = pushing || !!state.busy;
  const guard = s.row ? pushGuard(state.allow, state.folder.id, (state.allFolders && state.allFolders.length) ? state.allFolders : allowedFolders()) : null;
  const undoList = (s.row && s.row.push_summary && Array.isArray(s.row.push_summary.added_members)) ? s.row.push_summary.added_members : [];
  html += `<p class="hint">Each column is one plan in Planning Center, in date order. Dropdown changes re-check the rules and workload live. Blank = unfilled. Changes are saved only when you press Save changes.</p>
      <div class="toolbar">
        ${editable ? `<button class="btn" type="button" data-action="save-schedule" ${locked ? 'disabled' : ''}>Save changes</button>` : ''}
        ${editable && s.row && guard && guard.allowed ? `<button class="btn" type="button" data-action="push-pco" ${locked ? 'disabled' : ''}>${pushing ? 'Pushing…' : 'Push to PCO'}</button>` : ''}
        ${editable && s.row && guard && guard.allowed && undoList.length ? `<button class="btn secondary" type="button" data-action="undo-push" ${locked ? 'disabled' : ''}>Undo push</button>` : ''}
        <button class="btn secondary" type="button" data-action="copy-table">Copy table</button>
        ${editable && s.row && s.row.manual_edits ? `<button class="btn secondary" type="button" data-action="reset-schedule" ${locked ? 'disabled' : ''}>Reset to proposal</button>` : ''}
        ${editable && s.row ? `<button class="btn small danger" type="button" data-action="delete-proposal" ${locked ? 'disabled' : ''}>Delete proposal</button>` : ''}
        <span class="hint" id="editNote" style="margin:0">${s.row && s.row.manual_edits ? 'Showing saved edits.' : 'Showing the generated proposal.'}</span>
      </div>
      ${editable && s.row && guard && !guard.allowed ? `<p class="hint" style="margin:0 0 8px">${esc(guard.message)}</p>` : ''}
      ${editable && s.row && !pushMonthGuard(state.month).allowed ? `<p class="hint" style="margin:0 0 8px">${esc(PUSH_PAST_MONTH_MESSAGE)}</p>` : ''}
      <div id="scheduleTableBox">${scheduleTableHtml(model, s)}</div>
      <details style="margin-top:10px">
        <summary style="cursor:pointer;color:var(--navy);font-weight:600">Copy-ready table</summary>
        <textarea class="copy-area mono" id="copyArea" readonly>${esc(scheduleToText(s.data, s.schedule))}</textarea>
      </details>`;
  return html;
}

function pushedNoteHtml(row) {
  if (!row || !row.pushed_at) return '';
  const when = new Date(row.pushed_at).toLocaleString('en-US', { timeZone: 'America/New_York' });
  const sum = row.push_summary && typeof row.push_summary === 'object' ? row.push_summary : null;
  let counts = '';
  if (sum) {
    const skipped = Number.isFinite(Number(sum.skipped)) ? Number(sum.skipped) : (Array.isArray(sum.failed) ? sum.failed.length : 0);
    counts = ` Added ${Number(sum.added) || 0}, already there ${Number(sum.already) || 0}, skipped ${skipped}.`;
  }
  return `<p class="hint pushed-note" style="margin:0 0 8px">Pushed to Planning Center ${esc(when)}.${esc(counts)}</p>`;
}

function pushResultHtml(resp) {
  const v = pushStateView(resp);
  const cls = v.ok ? 'banner ok' : 'banner bad';
  let html = `<div class="${cls}" role="status"><strong>${esc(v.message)}</strong>`;
  if (!v.ok && (v.added || v.already)) {
    html += `<div class="small" style="margin-top:4px">Before it stopped: added ${v.added}, already there ${v.already}.</div>`;
  }
  if (v.addedMembers && v.addedMembers.length) {
    html += '<ul class="viol" style="margin-top:6px">';
    for (const m of v.addedMembers) {
      const where = [m.name, m.position, m.date].filter(Boolean).join(' · ');
      html += `<li>Added: ${esc(where)}</li>`;
    }
    html += '</ul>';
  }
  if (v.failed.length) {
    html += '<ul class="viol" style="margin-top:6px">';
    for (const f of v.failed) {
      const where = [f.name, f.position, f.date].filter(Boolean).join(' · ');
      html += `<li>${esc(where)}: ${esc(f.reason || 'Could not be added.')}</li>`;
    }
    html += '</ul>';
  }
  html += '</div>';
  return html;
}

function undoResultHtml(resp) {
  const v = undoStateView(resp);
  const cls = v.ok ? 'banner ok' : 'banner bad';
  let html = `<div class="${cls}" role="status"><strong>${esc(v.message)}</strong>`;
  if (!v.ok && (v.removed || v.alreadyGone)) {
    html += `<div class="small" style="margin-top:4px">Before it stopped: removed ${v.removed}, already removed there ${v.alreadyGone}.</div>`;
  }
  if (v.failed.length) {
    html += '<ul class="viol" style="margin-top:6px">';
    for (const f of v.failed) {
      const where = [f.name, f.position, f.date].filter(Boolean).join(' · ');
      html += `<li>${esc(where)}: ${esc(f.reason || 'Could not be removed.')}</li>`;
    }
    html += '</ul>';
  }
  html += '</div>';
  return html;
}

// Popup for names that match more than one Planning Center person. Resolves to
// { name: personId } for the picked names, or null when cancelled.
function askAmbiguousPicks(ambiguous) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'pick-modal';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML = `<div class="pick-card">
        <h3>More than one person has this name</h3>
        <p class="hint">Pick the right person for each name. If you leave one as "Skip this person", it is left out of this push and listed as skipped.</p>
        <div id="pickList"></div>
        <div class="toolbar" style="justify-content:flex-end;margin:12px 0 0">
          <button class="btn secondary" type="button" id="pickCancel">Cancel</button>
          <button class="btn" type="button" id="pickContinue">Continue</button>
        </div>
      </div>`;
    const list = wrap.querySelector('#pickList');
    for (const item of ambiguous) {
      const row = document.createElement('label');
      row.className = 'pick-row';
      const name = document.createElement('span');
      name.className = 'pick-name';
      name.textContent = item.name;
      const sel = document.createElement('select');
      sel.dataset.name = item.name;
      sel.innerHTML = '<option value="">Skip this person</option>' + (item.candidates || []).map((c) => {
        const detail = c.detail ? ` — ${c.detail}` : '';
        return `<option value="${esc(c.id)}">${esc(c.name)}${esc(detail)} (ID ${esc(c.id)})</option>`;
      }).join('');
      row.appendChild(name);
      row.appendChild(sel);
      list.appendChild(row);
    }
    const close = (value) => {
      wrap.remove();
      resolve(value);
    };
    wrap.querySelector('#pickCancel').addEventListener('click', () => close(null));
    wrap.querySelector('#pickContinue').addEventListener('click', () => {
      const picks = {};
      for (const sel of wrap.querySelectorAll('#pickList select')) {
        if (sel.value) picks[sel.dataset.name] = sel.value;
      }
      close(picks);
    });
    document.body.appendChild(wrap);
  });
}

function scheduleCardHtml(s) {
  const view = scheduleBoxView(s);
  const { box, hasProposal } = view;
  const folder = state.folder;
  const month = state.month;
  const data = s.data || null;
  const summary = s.checked ? s.checked.summary : (data && data.summary) || { critical: 0, attention: 0, notes: 0 };
  const generated = s.row && s.row.generated_at ? new Date(s.row.generated_at).toLocaleString('en-US', { timeZone: 'America/New_York' }) : '';
  const editable = canEdit();
  let html = `<section class="card">
      <h2>${esc(box.title)}</h2>`;
  const planKey = `${folder.id}|${month}`;
  if (state.planLoadingKey === planKey) html += `<p class="hint loading-plans" style="margin:0 0 8px">${esc(LOADING_PLANS_MESSAGE)}</p>`;
  if (state.planUpdatingKey === planKey) html += `<p class="hint updating-plans" style="margin:0 0 8px">${esc(UPDATING_PLANS_MESSAGE)}</p>`;
  if (state.planErrorKey === planKey) {
    const busy = state.planErrorDetail === 'busy';
    const msg = busy ? PLANS_BUSY_MESSAGE : PLANS_FETCH_FAILED_MESSAGE;
    html += `<p class="hint plan-error" style="margin:0 0 8px">${esc(msg)}</p>`;
  }
  if (box.refreshNote) html += `<p class="hint refresh-note" style="margin:0 0 8px">${esc(box.refreshNote)}</p>`;
  if (hasProposal) {
    html += `<p class="hint" style="margin:0 0 8px">Proposal built ${esc(generated)}${s.rulesRow ? ` · rules version ${s.rulesRow.version}` : ''}. Planning Center entries for this month are kept and open slots are filled around them. Push to PCO adds these people to Planning Center; it does not send request emails.</p>`;
    html += pushedNoteHtml(s.row);
    html += `<div id="bannerBox">${bannerForSummary(summary)}</div>`;
  } else {
    html += `<p class="hint" style="margin:0 0 8px">${esc(box.note)}. No proposal yet for ${esc(folder.name)} — ${esc(monthLabel(month))}. ${editable ? 'Press Run to build one from current Planning Center data and rules.' : 'A leader with edit access can build one.'}</p>`;
  }
  html += scheduleTableViewHtml(s, view);
  if (hasProposal && state.pushResult && state.pushResult.key === planKey) {
    const resultHtml = state.pushResult.resp && state.pushResult.resp.action === 'undo'
      ? undoResultHtml(state.pushResult.resp)
      : pushResultHtml(state.pushResult.resp);
    html += `<div id="pushResultBox" class="push-result">${resultHtml}</div>`;
  }
  if (!hasProposal) {
    html += '<div class="toolbar"><button class="btn secondary" type="button" data-action="go-rules">Open rules for this folder</button></div>';
  }
  html += '</section>';
  if (hasProposal) {
    html += `<section class="card">
      <h2>Rule Violations &amp; Exceptions</h2>
      <div id="violationsBox">${violationsHtml(s.checked)}</div>
    </section>

    <section class="card">
      <h2>Workload Summary</h2>
      <p class="hint">Proposed = assignment slots this month. Services = services served (a person in two slots one service counts once). Previous month comes from this folder's plans in Planning Center.</p>
      <div id="workloadBox">${workloadHtml(s.checked)}</div>
    </section>

    <section class="card">
      <h2>Final Recommendation</h2>
      <div id="recommendationBox">${recommendationHtml(s)}</div>
    </section>`;
  }
  html += previousVersionsHtml();
  html += '<footer class="page-foot">Planning Center is only changed when an editor presses Push to PCO. Request emails are sent from Planning Center.</footer>';
  return html;
}

function previousVersionsHtml() {
  const rows = state.scheduleHistory || [];
  if (!rows.length) return '';
  const editable = canEdit();
  let html = `<section class="card"><h2>Previous versions</h2>
    <p class="hint">The last 10 proposals for this month are kept here when a new one replaces them. Restoring a version keeps the current one in this list too.</p>
    <div class="table-wrap"><table class="plain"><thead><tr><th>Kept</th><th>Proposal built</th><th>Notes</th><th></th></tr></thead><tbody>`;
  for (const h of rows) {
    const saved = h.saved_at ? new Date(h.saved_at).toLocaleString('en-US', { timeZone: 'America/New_York' }) : '';
    const gen = h.generated_at ? new Date(h.generated_at).toLocaleString('en-US', { timeZone: 'America/New_York' }) : '';
    const kind = h.manual_edits != null ? 'included saved changes' : 'generated proposal';
    html += `<tr><td class="small muted">${esc(saved)}</td><td class="small muted">${esc(gen)}</td><td class="small">${esc(kind)}</td><td>${editable ? `<button class="btn small secondary" type="button" data-action="restore-schedule-version" data-id="${esc(h.id)}">Restore</button>` : ''}</td></tr>`;
  }
  html += '</tbody></table></div></section>';
  return html;
}

function renderSchedule() {
  const s = state.sched || { row: null, folder: state.folder };
  $('#main').innerHTML = readOnlyBanner() + scheduleControlsHtml() + scheduleCardHtml(s);
  updateRunUi();
}

function updateRunUi() {
  const box = $('#runStatus');
  const btn = $('#runBtn');
  if (!box && !btn) return;
  const run = state.run && state.run.key === `${state.folder.id}|${state.month}` ? state.run : null;
  const anyBusy = !!state.busy;
  if (!run) {
    if (box) box.innerHTML = '';
    if (btn) { btn.disabled = anyBusy; btn.textContent = 'Run'; }
    return;
  }
  const cls = run.phase === 'error' ? 'err-text' : run.phase === 'done' ? 'ok-text' : 'muted';
  if (box) box.innerHTML = `<span class="${cls}">${esc(run.message || '')}</span>`;
  if (btn) {
    const busy = run.phase === 'building';
    btn.disabled = busy || anyBusy;
    btn.textContent = busy ? 'Building…' : 'Run';
  }
}

async function callPushFunction(payload) {
  try {
    await state.api.ensureSession();
  } catch (e) {}
  const token = (state.api.session && state.api.session.access_token) || '';
  let res;
  try {
    res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/push-pco`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CONFIG.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    return { ok: false, not_deployed: true };
  }
  if (res.status === 404) return { ok: false, not_deployed: true };
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!data || typeof data !== 'object') return { ok: false };
  return data;
}

async function callRunFunction(payload) {
  try {
    await state.api.ensureSession();
  } catch (e) {}
  // Run carries the current AV state: ignore AV when the folder ignores it or
  // when the "Show AV positions" box is unchecked, so the build leaves AV out.
  if (payload && payload.action === 'run') {
    const showAv = !!(state.folder && state.showAv);
    const ignoreAv = !!(state.folder && (state.folder.ignore_av || !state.showAv));
    payload = { ...payload, ignoreAv, showAv };
  }
  const token = (state.api.session && state.api.session.access_token) || '';
  let res;
  try {
    res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/run-schedule`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CONFIG.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    return { ok: false, not_set_up: true };
  }
  if (res.status === 404) return { ok: false, not_set_up: true };
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!data || typeof data !== 'object') return { ok: false };
  return data;
}

async function startRun() {
  const key = `${state.folder.id}|${state.month}`;
  const token = (state.runToken || 0) + 1;
  state.runToken = token;
  const record = createActionRecord({
    action: 'run',
    phase: 'building',
    folderId: state.folder.id,
    folderName: state.folder.name,
    month: state.month,
    startedAt: Date.now(),
    baseline: baselineFromRow(state.sched && state.sched.row),
  });
  state.run = { key, phase: 'building', message: busyMessage('run'), runId: null };
  putBusy(record);
  renderSchedule();
  const resp = await callRunFunction({ action: 'run', folderId: state.folder.id, month: state.month });
  if (state.runToken !== token) return;
  const view = runStateView(resp.ok ? { ...resp, state: resp.state || (resp.runId ? 'queued' : '') } : resp);
  if (view.phase === 'building') {
    state.run = { key, phase: 'building', message: view.message, runId: resp.runId || null };
    replaceBusy({ phase: 'building', runId: resp.runId || '' });
    updateRunUi();
    if (state.run.runId) {
      pollRun(token, key, state.run.runId);
    } else {
      clearBusy();
      state.run = { key, phase: 'error', message: RUN_FAILED_MESSAGE, runId: null };
      updateRunUi();
      showFinishOverlay(RUN_FAILED_MESSAGE, 'error');
      toast(RUN_FAILED_MESSAGE, 'bad');
    }
    return;
  }
  clearBusy();
  if (view.phase === 'done') {
    state.run = { key, phase: 'done', message: view.message || 'Schedule built.', runId: resp.runId || null };
    if (key === `${state.folder.id}|${state.month}`) await loadSchedule();
    updateRunUi();
    showFinishOverlay(state.run.message, 'done');
    toast(state.run.message);
    return;
  }
  state.run = { key, phase: 'error', message: view.message || RUN_FAILED_MESSAGE, runId: resp.runId || null };
  updateRunUi();
  showFinishOverlay(state.run.message, 'error');
  toast(state.run.message, 'bad');
}

async function pollRun(token, key, runId) {
  const started = Date.now();
  while (state.runToken === token && Date.now() - started < 20 * 60 * 1000) {
    await new Promise((r) => setTimeout(r, 3000));
    if (state.runToken !== token) return;
    const resp = await callRunFunction({ action: 'status', runId });
    if (state.runToken !== token) return;
    const view = runStateView(resp);
    if (view.phase === 'building') {
      state.run = { ...(state.run || {}), key, phase: 'building', message: view.message, runId };
      replaceBusy({ phase: 'building', runId });
      updateRunUi();
      continue;
    }
    clearBusy();
    if (view.phase === 'done') {
      state.run = { key, phase: 'done', message: view.message || 'Schedule built.', runId };
      if (key === `${state.folder.id}|${state.month}`) await loadSchedule();
      updateRunUi();
      showFinishOverlay(state.run.message, 'done');
      toast(state.run.message);
      return;
    }
    state.run = { key, phase: 'error', message: view.message || RUN_FAILED_MESSAGE, runId };
    updateRunUi();
    showFinishOverlay(state.run.message, 'error');
    toast(state.run.message, 'bad');
    return;
  }
  if (state.runToken === token) {
    clearBusy();
    state.run = { ...(state.run || {}), key, phase: 'error', message: 'The build is taking too long. Try again in a few minutes.', runId };
    updateRunUi();
    showFinishOverlay(state.run.message, 'error');
    toast(state.run.message, 'bad');
  }
}

// ---------- Recover a Run, Push or Undo after leaving the page ----------

async function applyRecoveredDecision(record, decision) {
  const isCurrent = () => record.key === `${state.folder.id}|${state.month}`;
  if (decision && decision.status === 'finished') {
    if (record.action === 'run') {
      state.run = { key: record.key, phase: decision.error ? 'error' : 'done', message: decision.message, runId: record.runId || null };
      if (decision.error) state.pushResult = null;
    } else {
      state.pushResult = { key: record.key, resp: decision.result };
    }
    if (isCurrent()) await loadSchedule();
    else if (state.tab === 'schedule') renderSchedule();
    updateRunUi();
    showFinishOverlay(decision.message, decision.error ? 'error' : 'done');
    toast(decision.message, decision.error ? 'bad' : '');
    return;
  }
  if (isCurrent()) await loadSchedule();
  else if (state.tab === 'schedule') renderSchedule();
  showFinishOverlay(decision.message || ACTION_MAYBE_FINISHED_MESSAGE, 'info');
  toast(decision.message || ACTION_MAYBE_FINISHED_MESSAGE);
}

async function recoverRunningAction() {
  if (!state.api || !state.allow || !state.folder) return;
  if (state.busy || state.recovering) return;
  const storage = overlayStorage();
  const record = readRunningAction(storage);
  if (!record) return;
  state.recovering = true;
  let decision = null;
  try {
    state.busy = record;
    if (record.action !== 'run') state.pushKey = record.key;
    showBusyOverlay(record, { recovering: true });
    if (state.tab === 'schedule' && state.sched) renderSchedule();
    while (true) {
      let row = null;
      let loaded = true;
      try {
        const rows = await state.api.select('schedules', `folder_id=eq.${enc(record.folderId)}&month=eq.${enc(record.month)}&select=*`);
        row = rows && rows[0] ? rows[0] : null;
      } catch (err) {
        loaded = false;
        console.error('could not check the last action', err);
      }
      if (!loaded) {
        decision = { status: 'unknown', stale: false, message: ACTION_MAYBE_FINISHED_MESSAGE, refresh: true, clear: true };
        break;
      }
      decision = recoveryDecision(record, row, Date.now());
      if (decision.status === 'finished' || decision.status === 'unknown') break;
      if (decision.status === 'poll_run' && decision.runId) {
        showBusyOverlay(record, { recovering: true, message: busyMessage('run', { recover: true }), note: ACTION_STILL_WORKING_NOTE });
        const resp = await callRunFunction({ action: 'status', runId: decision.runId });
        const runDecision = recoveredRunView(resp);
        decision = runDecision;
        if (runDecision.status === 'finished' || runDecision.status === 'unknown') break;
      } else {
        showBusyOverlay(record, { recovering: true, message: decision.message, note: ACTION_STILL_WORKING_NOTE });
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
  } catch (err) {
    console.error('last action recovery failed', err);
    decision = { status: 'unknown', stale: false, message: ACTION_MAYBE_FINISHED_MESSAGE, refresh: true, clear: true };
  }
  clearBusy();
  state.recovering = false;
  if (state.pushKey === record.key) state.pushKey = '';
  try {
    await applyRecoveredDecision(record, decision || { status: 'unknown', message: ACTION_MAYBE_FINISHED_MESSAGE });
  } catch (err) {
    console.error('last action result could not be shown', err);
    try { if (record.key === `${state.folder.id}|${state.month}`) await loadSchedule(); } catch (e) {}
    showFinishOverlay(ACTION_MAYBE_FINISHED_MESSAGE, 'info');
    toast(ACTION_MAYBE_FINISHED_MESSAGE);
  } finally {
    updateRunUi();
  }
}

function bannerForSummary(summary) {
  if (summary.critical) return `<div class="banner bad">${summary.critical} critical item${summary.critical === 1 ? '' : 's'} must be fixed before entering the schedule. ${summary.attention} attention item${summary.attention === 1 ? '' : 's'}.</div>`;
  if (summary.attention) return `<div class="banner warn">${summary.attention} item${summary.attention === 1 ? '' : 's'} need review before entering the schedule.</div>`;
  return '<div class="banner ok">No critical or attention items. Review the schedule, then save it or push it to Planning Center.</div>';
}

function updateScheduleResults() {
  const s = state.sched;
  if (!s || !s.row || s.data.emptyReason === 'no_plans') return;
  s.checked = checkSchedule(s.schedule, s.ctx);
  const summary = s.checked.summary;
  const banner = $('#bannerBox');
  if (banner) banner.innerHTML = bannerForSummary(summary);
  const v = $('#violationsBox');
  if (v) v.innerHTML = violationsHtml(s.checked);
  const w = $('#workloadBox');
  if (w) w.innerHTML = workloadHtml(s.checked);
  const r = $('#recommendationBox');
  if (r) r.innerHTML = recommendationHtml(s);
  const ca = $('#copyArea');
  if (ca) ca.value = scheduleToText(s.data, s.schedule);
  const tb = $('#scheduleTableBox');
  if (tb) tb.innerHTML = scheduleTableHtml(scheduleModelFor(s, 'proposed'), s);
  const note = $('#editNote');
  if (note) note.textContent = s.dirty ? 'Edited — not saved yet.' : s.row.manual_edits ? 'Showing saved edits.' : 'Showing the generated proposal.';
}

// ---------- Rules tab ----------

async function ensurePcoPeople() {
  if (!state.pcoPeople) {
    try {
      state.pcoPeople = await state.api.select('pco_people', 'select=id,full_name&order=full_name.asc');
    } catch (e) {
      state.pcoPeople = [];
    }
  }
  return state.pcoPeople;
}

function rosterNames() {
  return teamPeople(state.folder.roster || []);
}
function pendingPeopleNames() {
  const rv = state.rulesView;
  if (!rv) return [];
  return splitRulePeople(rv.edit.people || {}, state.folder.roster || []).pending;
}
function allPeopleNames() {
  return uniq([...rosterNames(), ...pendingPeopleNames()]).sort((a, b) => a.localeCompare(b));
}
function allowedPositions() {
  const rv = state.rulesView;
  return uniq([
    ...(state.folder.positions || []),
    ...((rv && rv.edit.positions) || []),
    ...((rv && rv.positionCatalog) || []),
  ]);
}
function validationOptions() {
  return {
    rosterNames: rosterNames(),
    extraNames: (state.pcoPeople || []).map((p) => p.full_name),
    allowedPositions: allowedPositions(),
    folderId: state.folder.id,
    folderName: state.folder.name,
  };
}

async function loadRules() {
  const folder = state.folder;
  $('#main').innerHTML = '<div class="card"><p class="muted">Loading rules…</p></div>';
  const [ruleRows, folderRows, categoryRows, planRows] = await Promise.all([
    state.api.select('rules', `folder_id=eq.${enc(folder.id)}&select=*`),
    state.api.select('service_types', `id=eq.${enc(folder.id)}&select=*`),
    state.api.select('position_categories', `folder_id=eq.${enc(folder.id)}&select=*`).catch(() => []),
    state.api.select('schedule_plans', `folder_id=eq.${enc(folder.id)}&month=eq.${enc(state.month)}&select=*`).catch(() => []),
  ]);
  if (folderRows && folderRows[0]) Object.assign(folder, folderRows[0]);
  await ensurePcoPeople();
  const saved = ruleRows && ruleRows[0] ? ruleRows[0] : null;
  const base = saved ? clone(migrateRules(saved.rules, folder)) : emptyRules(folder, { positions: folder.positions || [] });
  // Position list and categories for this folder. Include every position from
  // Planning Center teams, the rules file and the month's plans, so new or
  // uncategorized positions still show up and stay in every dropdown.
  const planPositions = planRows && planRows[0] ? positionsFromPlans(planRows[0].plans) : [];
  const savedCategories = categoryRows && categoryRows[0] ? categoryRows[0].categories || {} : {};
  const categoryInfo = effectivePositionCategories({
    positions: uniq([...(folder.positions || []), ...((base && base.positions) || [])]),
    planPositions,
    positionTeams: folder.position_teams || {},
    saved: savedCategories,
  });
  state.positionCategories = clone(categoryInfo.categories);
  state.rulesView = {
    savedRow: saved,
    saved: clone(base),
    edit: clone(base),
    errors: [],
    importText: '',
    importResult: null,
    searchQuery: '',
    promptText: '',
    promptCopied: false,
    categoryRow: categoryRows && categoryRows[0] ? categoryRows[0] : null,
    categories: clone(categoryInfo.categories),
    categoriesInitial: clone(categoryInfo.categories),
    categoryMeta: categoryInfo.guesses || {},
    categoryTeams: categoryInfo.teams || {},
    positionCatalog: categoryInfo.positions || [],
  };
  renderRules();
}

function personRowHtml(name) {
  const rv = state.rulesView;
  const editable = canEdit();
  const dis = editable ? '' : 'disabled';
  const rosterPerson = (state.folder.roster || []).find((r) => String((r && r.name) || '').replace(/\s+/g, ' ').trim() === name) || null;
  const rule = rv.edit.people[name];
  const defFreq = (rv.edit.defaults && rv.edit.defaults.frequency) || DEFAULT_FREQUENCY;
  const freq = rule && rule.frequency ? rule.frequency : '';
  const positions = rule && Array.isArray(rule.positions) && rule.positions.length ? rule.positions : (rosterPerson && rosterPerson.positions) || [];
  const share = (rule && rule.cannotShareSundayWith) || [];
  const others = allPeopleNames().filter((n) => n !== name);
  const freqOptions = ['<option value="">Use default (' + esc(frequencyLabel(defFreq)) + ')</option>']
    .concat(FREQUENCIES.map((f) => `<option value="${esc(f.value)}" ${freq === f.value ? 'selected' : ''}>${esc(f.label)}</option>`))
    .join('');
  const max = rule && rule.maxPerMonth != null ? rule.maxPerMonth : '';
  const maxOptions = ['<option value="">No extra cap</option>']
    .concat([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option value="${n}" ${String(max) === String(n) ? 'selected' : ''}>${n} per month</option>`))
    .join('');
  const defaultPos = rule && rule.defaultPosition ? rule.defaultPosition : '';
  const defaultPosOptions = optionList(positions, defaultPos, 'No default');
  const ignoreText = rule && Array.isArray(rule.ignoreOtherAssignments) ? rule.ignoreOtherAssignments.join(', ') : '';
  const shareList = others.length
    ? others.map((o) => `<label><input type="checkbox" data-change="share" data-person="${esc(name)}" data-other="${esc(o)}" ${share.includes(o) ? 'checked' : ''} ${dis}> ${esc(o)}</label>`).join('')
    : '<span class="muted small">No other people yet.</span>';
  return `<tr>
    <td>
      <div class="person-name">${esc(name)}</div>
      <div class="person-pos">${esc(positions.length ? positions.join(', ') : 'no positions yet')}</div>
    </td>
    <td><select data-change="person-field" data-person="${esc(name)}" data-field="frequency" ${dis}>${freqOptions}</select></td>
    <td><select data-change="person-field" data-person="${esc(name)}" data-field="maxPerMonth" ${dis}>${maxOptions}</select></td>
    <td><input type="checkbox" data-change="person-field" data-person="${esc(name)}" data-field="priority" ${rule && rule.priority ? 'checked' : ''} ${dis} aria-label="Schedule first for ${esc(name)}"></td>
    <td><input type="checkbox" data-change="person-field" data-person="${esc(name)}" data-field="exemptRest" ${rule && rule.exemptRest ? 'checked' : ''} ${dis} aria-label="Exempt from rest rules for ${esc(name)}"></td>
    <td><select data-change="person-field" data-person="${esc(name)}" data-field="defaultPosition" ${dis} aria-label="Default position for ${esc(name)}">${defaultPosOptions}</select></td>
    <td>
      <details class="share"><summary>${share.length ? `${share.length} selected` : 'Choose names'}</summary><div class="share-list">${shareList}</div></details>
      ${share.length ? `<div class="person-pos">${esc(share.join(', '))}</div>` : ''}
    </td>
    <td><input type="text" class="ignore-input" data-input="person-ignore" data-person="${esc(name)}" value="${esc(ignoreText)}" placeholder="e.g. Cabin" aria-label="Ignore other assignments for ${esc(name)}" ${dis}></td>
    <td><input type="text" class="note-input" data-input="person-note" data-person="${esc(name)}" value="${esc((rule && rule.note) || '')}" placeholder="Optional note (not used by scheduler)" ${dis}></td>
  </tr>`;
}

function searchResultsHtml() {
  const rv = state.rulesView;
  const q = rv.searchQuery.trim().toLowerCase();
  if (!q) return '';
  const result = searchPeople({
    roster: state.folder.roster || [],
    pcoPeople: state.pcoPeople || [],
    query: rv.searchQuery,
    rulePeople: rv.edit.people || {},
  });
  if (!result.team.length && !result.outside.length) return '<p class="hint" style="margin-top:8px">No matches. Check the spelling in Planning Center.</p>';
  let html = '<div class="search-results">';
  for (const name of result.team) {
    html += `<div class="search-result"><span>${esc(name)} <span class="muted">· already on the team (listed above)</span></span></div>`;
  }
  for (const name of result.outside) {
    html += `<div class="search-result"><span>${esc(name)} <span class="muted">· in Planning Center, not on this team</span></span><button class="btn small secondary" type="button" data-action="add-person" data-name="${esc(name)}">Add rule</button></div>`;
  }
  html += '</div>';
  return html;
}

function importResultHtml() {
  const rv = state.rulesView;
  const r = rv.importResult;
  if (!r) return '';
  if (!r.ok) {
    return `<div class="banner bad" style="margin-top:10px"><strong>The file was rejected. Nothing was saved.</strong><ul class="error-list">${r.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>`;
  }
  let html = `<div class="banner ok" style="margin-top:10px">The file is valid${r.warnings && r.warnings.length ? ' with notes' : ''}. Review the changes, then confirm.</div>`;
  if (r.warnings && r.warnings.length) {
    html += `<ul class="viol" style="margin-bottom:8px">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`;
  }
  html += `<h3>What will change</h3><ul class="diff-list">${r.diff.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`;
  if (canEdit()) {
    html += `<div class="toolbar"><button class="btn" type="button" data-action="confirm-import">Confirm and save</button><button class="btn secondary" type="button" data-action="cancel-import">Cancel</button></div>`;
  } else {
    html += '<p class="hint">Only an editor can save imported rules.</p>';
  }
  return html;
}

function optionList(items, selected, emptyLabel) {
  let html = emptyLabel != null ? `<option value="">${esc(emptyLabel)}</option>` : '';
  for (const it of items) {
    const value = typeof it === 'string' ? it : it.value;
    const label = typeof it === 'string' ? it : it.label;
    html += `<option value="${esc(value)}" ${String(selected) === String(value) ? 'selected' : ''}>${esc(label)}</option>`;
  }
  return html;
}

function categoryEffectText(categories) {
  const list = Object.entries(categories || {});
  const av = list.filter(([, c]) => c === 'av').map(([p]) => p);
  const band = list.filter(([, c]) => c === 'band').map(([p]) => p);
  return `AV positions: ${av.join(', ') || 'none'}. Band positions: ${band.join(', ') || 'none'}. Other positions stay normal.`;
}

function categoryRowsHtml() {
  const rv = state.rulesView;
  const editable = canEdit();
  const dis = editable ? '' : 'disabled';
  const positions = rv.positionCatalog || [];
  if (!positions.length) {
    return '<p class="muted">No positions from Planning Center yet. Run the schedule or refresh folder data first.</p>';
  }
  return `<div class="cat-list">${positions
    .map((pos) => {
      const value = (rv.categories && rv.categories[pos]) || 'other';
      const teams = (rv.categoryTeams && rv.categoryTeams[pos]) || [];
      const meta = rv.categoryMeta && rv.categoryMeta[pos] ? rv.categoryMeta[pos] : {};
      const teamText = teams.length
        ? `Planning Center team: ${teams.join(', ')}`
        : meta.source === 'saved'
          ? 'Saved category'
          : 'No Planning Center team match; guessed from the name';
      return `<div class="cat-row">
          <div class="cat-name">
            <strong>${esc(pos)}</strong>
            <div class="hint cat-team">${esc(teamText)}</div>
          </div>
          <label class="cat-pick">
            <span class="muted small">Category</span>
            <select data-change="position-category" data-position="${esc(pos)}" ${dis} aria-label="Category for ${esc(pos)}">${optionList(POSITION_CATEGORIES, value)}</select>
          </label>
        </div>`;
    })
    .join('')}</div>`;
}

function renderRules() {
  const rv = state.rulesView;
  if (!rv) return;
  const editable = canEdit();
  const dis = editable ? '' : 'disabled';
  const folder = state.folder;
  const roster = folder.roster || [];
  const team = teamPeople(roster);
  const names = allPeopleNames();
  const positions = allowedPositions();
  const pendingPeople = splitRulePeople(rv.edit.people || {}, roster).pending;
  const dirty = JSON.stringify(rv.saved) !== JSON.stringify(rv.edit);

  const pairRows = (rv.edit.pairs || [])
    .map((p, i) => `<tr>
      <td><select data-change="pair-field" data-index="${i}" data-field="a" ${dis}>${optionList(names, p.people && p.people[0], 'Choose person')}</select></td>
      <td><select data-change="pair-field" data-index="${i}" data-field="b" ${dis}>${optionList(names, p.people && p.people[1], 'Choose person')}</select></td>
      <td><select data-change="pair-field" data-index="${i}" data-field="rule" ${dis}>${optionList(PAIR_RULES, p.rule)}</select></td>
      <td><input type="text" class="note-input" data-input="pair-note" data-index="${i}" value="${esc(p.note || '')}" placeholder="Optional note" ${dis}></td>
      <td><button class="btn small danger" type="button" data-action="remove-pair" data-index="${i}" ${dis}>Remove</button></td>
    </tr>`)
    .join('');

  const posRuleRows = (rv.edit.positionRules || [])
    .map((p, i) => `<tr>
      <td><select data-change="position-rule-field" data-index="${i}" data-field="pa" ${dis}>${optionList(positions, p.positions && p.positions[0], 'Choose position')}</select></td>
      <td><select data-change="position-rule-field" data-index="${i}" data-field="pb" ${dis}>${optionList(positions, p.positions && p.positions[1], 'Choose position')}</select></td>
      <td><select data-change="position-rule-field" data-index="${i}" data-field="rule" ${dis}>${optionList(POSITION_RULES, p.rule)}</select></td>
      <td><input type="text" class="note-input" data-input="position-rule-note" data-index="${i}" value="${esc(p.note || '')}" placeholder="Optional note" ${dis}></td>
      <td><button class="btn small danger" type="button" data-action="remove-position-rule" data-index="${i}" ${dis}>Remove</button></td>
    </tr>`)
    .join('');

  const replacementLimitOptions = Array.from({ length: 10 }, (_, i) => ({
    value: String(i + 1),
    label: i === 0 ? '1 service a month' : `${i + 1} services a month`,
  }));
  const replacementRows = (rv.edit.replacements || [])
    .map((r, i) => `<tr>
      <td><select data-change="replacement-field" data-index="${i}" data-field="by" ${dis}>${optionList(names, r.by, 'Replacement')}</select></td>
      <td><select data-change="replacement-field" data-index="${i}" data-field="for" ${dis}>${optionList(names, r.for, 'Replaces')}</select></td>
      <td><select data-change="replacement-field" data-index="${i}" data-field="position" ${dis}>${optionList(positions, r.position, 'Position')}</select></td>
      <td><select data-change="replacement-field" data-index="${i}" data-field="maxPerMonth" ${dis} aria-label="Monthly limit">${optionList(replacementLimitOptions, String(r.maxPerMonth || 1))}</select></td>
      <td><select data-change="replacement-field" data-index="${i}" data-field="when" ${dis}>${optionList(REPLACEMENT_WHEN, r.when || 'when_available')}</select></td>
      <td><button class="btn small danger" type="button" data-action="remove-replacement" data-index="${i}" ${dis}>Remove</button></td>
    </tr>`)
    .join('');

  const preferenceRows = (rv.edit.preferences || [])
    .map((p, i) => `<tr>
      <td><select data-change="preference-field" data-index="${i}" data-field="person" ${dis}>${optionList(names, p.person, 'Person')}</select></td>
      <td><select data-change="preference-field" data-index="${i}" data-field="position" ${dis}>${optionList(positions, p.position, 'Position')}</select></td>
      <td><select data-change="preference-field" data-index="${i}" data-field="preference" ${dis}>${optionList(PREFERENCE_CHOICES, p.preference)}</select></td>
      <td><input type="text" class="note-input" data-input="preference-note" data-index="${i}" value="${esc(p.note || '')}" placeholder="Optional note" ${dis}></td>
      <td><button class="btn small danger" type="button" data-action="remove-preference" data-index="${i}" ${dis}>Remove</button></td>
    </tr>`)
    .join('');

  const defaults = rv.edit.defaults || { frequency: DEFAULT_FREQUENCY, noBackToBack: true };
  const categoriesDirty = JSON.stringify(rv.categories || {}) !== JSON.stringify(rv.categoriesInitial || {});

  let html = readOnlyBanner();
  html += `
    <section class="card">
      <h2>Rules for ${esc(folder.name)}</h2>
      <p class="hint">Rules belong to this folder only. Students, Forge and other folders have their own separate rules. The scheduler never counts service in other folders. ${rv.savedRow ? `Current version ${rv.savedRow.version}${rv.savedRow.updated_by ? `, last changed by ${esc(rv.savedRow.updated_by)}` : ''}.` : 'No saved rules yet; the defaults below apply until you save.'}</p>
      <div class="toolbar">
        ${editable ? `<button class="btn" type="button" data-action="save-rules">Save rules</button>` : ''}
        <button class="btn secondary" type="button" data-action="start-ai">Start with AI</button>
        <span class="hint" id="rulesDirty" style="margin:0">${dirty ? 'Unsaved changes' : 'No unsaved changes'}</span>
      </div>
      ${rv.errors && rv.errors.length ? `<div class="banner bad"><strong>Rules were not saved. Fix these items:</strong><ul class="error-list">${rv.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
      ${rv.promptText ? `<details ${rv.promptCopied ? '' : 'open'} style="margin-top:8px"><summary style="cursor:pointer;color:var(--navy);font-weight:600">AI prompt and current rules file ${rv.promptCopied ? '(copied to clipboard)' : '(copy the text below)'}</summary><textarea class="copy-area mono" id="promptArea" readonly style="margin-top:8px">${esc(rv.promptText)}</textarea></details>` : ''}
    </section>

    <section class="card">
      <h2>App-wide default rule</h2>
      <p class="hint">This applies to everyone in this folder who has no personal rule below. "Once a month" is the default for a new folder.</p>
      <div class="toolbar">
        <label class="checkbox-line">Default: <select data-change="default-rule" data-field="frequency" ${dis}>${optionList(FREQUENCIES, defaults.frequency || DEFAULT_FREQUENCY)}</select></label>
        <label class="checkbox-line"><input type="checkbox" data-change="default-rule" data-field="noBackToBack" ${defaults.noBackToBack !== false ? 'checked' : ''} ${dis}> No back-to-back services (7 days apart or less)</label>
      </div>
    </section>

    <section class="card" id="positionCategoriesCard">
      <h2>Position categories</h2>
      <p class="hint">Each position in this folder is AV, Band or Other. AV positions are hidden when Show AV positions is off, and Greer builds leave AV positions out of the plan, conflicts and workload when the folder ignores AV. Band positions are the band and vocal roles. Other positions stay normal. The first guess comes from the Planning Center team, then from the position name. Change any row, then press Save categories. New Planning Center positions appear here on the next load as Other if there is no guess.</p>
      <p class="hint" id="catEffectNote">${esc(categoryEffectText(rv.categories || {}))}</p>
      ${categoryRowsHtml()}
      <div class="toolbar">
        ${editable ? '<button class="btn" type="button" id="saveCategoriesBtn" data-action="save-categories">Save categories</button>' : ''}
        <span class="hint" id="catsDirty" style="margin:0">${categoriesDirty ? 'Unsaved changes' : 'No unsaved changes'}</span>
      </div>
    </section>

    <section class="card">
      <h2>People and rules</h2>
      <p class="hint">Only people on this folder's team in Planning Center are listed. Changes are made with fixed choices only. "Default position" strongly prefers that position for the person. "Ignore other assignments" hides matching team or position names in other services from conflict checks and previous-month workload (for example: Cabin). Notes are for people and are ignored by the scheduler.</p>
      <div class="table-wrap">
        <table class="rules-table">
          <thead><tr><th>Person</th><th>How often</th><th>Max per month</th><th>Schedule first</th><th>Exempt from rest rules</th><th>Default position</th><th>Can't share a Sunday with</th><th>Ignore other assignments</th><th>Note</th></tr></thead>
          <tbody>
            ${team.length ? team.map((name) => personRowHtml(name)).join('') : '<tr><td colspan="9" class="muted">No one is on this folder\'s team in Planning Center yet. Add people to the team in Planning Center, then build the schedule again.</td></tr>'}
          </tbody>
        </table>
      </div>
      <h3>Add a person from Planning Center</h3>
      <p class="hint">Search the team and everyone else in Planning Center. A person outside the team does not get a row here. Add them to the team in Planning Center, then build the schedule again, and they get a row.</p>
      <div class="search-box">
        <input type="text" id="personSearch" data-input="person-search" value="${esc(rv.searchQuery)}" placeholder="Search Planning Center people by name" ${dis}>
      </div>
      <div id="personSearchResults">${searchResultsHtml()}</div>
      ${pendingPeople.length ? `<div class="team-note" id="pendingNotes">${pendingPeople.map((n) => `<div class="search-result"><span><span class="not-team">not on team</span> ${esc(teamNote(n, folder.name))}</span><button class="btn small secondary" type="button" data-action="remove-pending" data-name="${esc(n)}" ${dis}>Remove rule</button></div>`).join('')}</div>` : ''}
    </section>

    <section class="card">
      <h2>Pair rules</h2>
      <p class="hint">Two people who should not serve in the same service.</p>
      ${pairRows ? `<div class="table-wrap"><table class="rules-table"><thead><tr><th>Person</th><th>Person</th><th>Rule</th><th>Note</th><th></th></tr></thead><tbody>${pairRows}</tbody></table></div>` : '<p class="muted">No pair rules yet.</p>'}
      <div class="toolbar"><button class="btn secondary small" type="button" data-action="add-pair" ${dis}>Add pair rule</button></div>
    </section>

    <section class="card">
      <h2>Position rules</h2>
      <p class="hint">Positions that should not both be filled in the same service.</p>
      ${posRuleRows ? `<div class="table-wrap"><table class="rules-table"><thead><tr><th>Position</th><th>Position</th><th>Rule</th><th>Note</th><th></th></tr></thead><tbody>${posRuleRows}</tbody></table></div>` : '<p class="muted">No position rules yet.</p>'}
      <div class="toolbar"><button class="btn secondary small" type="button" data-action="add-position-rule" ${dis}>Add position rule</button></div>
    </section>

    <section class="card">
      <h2>Replacement rules</h2>
      <p class="hint">The replacement serves in place of the other person in that position, up to the monthly limit, when available. For example: Max Borden replaces Will Vaughan as Worship Leader, up to 5 services a month.</p>
      ${replacementRows ? `<div class="table-wrap"><table class="rules-table"><thead><tr><th>Replacement</th><th>Replaces</th><th>Position</th><th>Monthly limit</th><th>When</th><th></th></tr></thead><tbody>${replacementRows}</tbody></table></div>` : '<p class="muted">No replacement rules.</p>'}
      <div class="toolbar"><button class="btn secondary small" type="button" data-action="add-replacement" ${dis}>Add replacement rule</button></div>
    </section>

    <section class="card">
      <details>
        <summary style="cursor:pointer;color:var(--navy);font-weight:600">Advanced: position preferences (soft)</summary>
        <p class="hint">Avoid or prefer a person in a position. These are gentle preferences, not hard rules.</p>
        ${preferenceRows ? `<div class="table-wrap"><table class="rules-table"><thead><tr><th>Person</th><th>Position</th><th>Preference</th><th>Note</th><th></th></tr></thead><tbody>${preferenceRows}</tbody></table></div>` : '<p class="muted">No position preferences.</p>'}
        <div class="toolbar"><button class="btn secondary small" type="button" data-action="add-preference" ${dis}>Add preference</button></div>
      </details>
    </section>

    <section class="card">
      <details class="import-box" ${rv.importResult ? 'open' : ''}>
        <summary style="cursor:pointer;color:var(--navy);font-weight:600">Import rules</summary>
        <p class="hint" style="margin-top:8px">Paste a rules file from an AI (or upload a .json file). The app checks every field, shows what changed, rejects anything it does not recognize, and saves only after you confirm.</p>
        <input type="file" accept=".json,application/json" data-change="import-file" ${dis}>
        <textarea class="mono" id="importText" data-input="import-text" placeholder="Paste the rules file JSON here" style="margin-top:8px" ${dis}>${esc(rv.importText || '')}</textarea>
        <div class="toolbar"><button class="btn secondary" type="button" data-action="check-import" ${dis}>Check file</button></div>
        <div id="importResultBox">${importResultHtml()}</div>
      </details>
    </section>`;
  $('#main').innerHTML = html;
}

function updateRulesDirty() {
  const rv = state.rulesView;
  const el = $('#rulesDirty');
  if (!rv || !el) return;
  el.textContent = JSON.stringify(rv.saved) !== JSON.stringify(rv.edit) ? 'Unsaved changes' : 'No unsaved changes';
}

function updateCategoriesDirty() {
  const rv = state.rulesView;
  if (!rv) return;
  const el = $('#catsDirty');
  if (el) {
    el.textContent = JSON.stringify(rv.categories || {}) !== JSON.stringify(rv.categoriesInitial || {})
      ? 'Unsaved changes'
      : 'No unsaved changes';
  }
  const note = $('#catEffectNote');
  if (note) note.textContent = categoryEffectText(rv.categories || {});
}

async function saveCategories() {
  const rv = state.rulesView;
  if (!rv || !canEdit()) return false;
  const catalog = uniq([...(rv.positionCatalog || []), ...Object.keys(rv.categories || {})]);
  const categories = {};
  for (const pos of catalog) categories[pos] = normalizeCategory(rv.categories[pos]) || 'other';
  await state.api.upsert(
    'position_categories',
    { folder_id: state.folder.id, categories, updated_by: state.email, updated_at: new Date().toISOString() },
    'folder_id'
  );
  const rows = await state.api.select('position_categories', `folder_id=eq.${enc(state.folder.id)}&select=*`);
  const saved = rows && rows[0] ? rows[0].categories || categories : categories;
  rv.categoryRow = rows && rows[0] ? rows[0] : null;
  rv.positionCatalog = uniq([...(rv.positionCatalog || []), ...Object.keys(saved)]);
  rv.categories = clone(saved);
  rv.categoriesInitial = clone(saved);
  rv.categoryMeta = Object.fromEntries(
    Object.keys(saved).map((pos) => [pos, { category: saved[pos], source: 'saved', teams: (rv.categoryTeams && rv.categoryTeams[pos]) || [] }])
  );
  state.positionCategories = clone(saved);
  renderRules();
  toast('Position categories saved. The Schedule tab now uses them.');
  return true;
}

async function saveRules(rulesToSave) {
  const rv = state.rulesView;
  const v = validateRules(rulesToSave, validationOptions());
  if (!v.ok) {
    rv.errors = v.errors;
    renderRules();
    toast('Rules were not saved. Fix the items listed.', 'bad');
    return false;
  }
  await state.api.upsert('rules', { folder_id: state.folder.id, rules: v.rules, updated_by: state.email }, 'folder_id');
  const ruleRows = await state.api.select('rules', `folder_id=eq.${enc(state.folder.id)}&select=*`);
  const row = ruleRows[0];
  rv.savedRow = row;
  rv.saved = clone(row.rules);
  rv.edit = clone(row.rules);
  rv.errors = [];
  rv.importResult = null;
  rv.importText = '';
  renderRules();
  toast(`Rules saved. Version ${row.version}.`);
  return true;
}

async function startWithAi() {
  const rv = state.rulesView;
  const prompt = buildAiPrompt({
    folder: state.folder,
    rules: rv.edit,
    roster: state.folder.roster || [],
    pcoPeople: state.pcoPeople || [],
    positions: allowedPositions(),
  });
  rv.promptText = prompt;
  let copied = false;
  try {
    await navigator.clipboard.writeText(prompt);
    copied = true;
  } catch (e) {
    copied = false;
  }
  rv.promptCopied = copied;
  renderRules();
  toast(copied ? 'Copied the prompt and rules file. Paste it into your AI.' : 'Could not copy automatically. Copy the text from the box that opened.', copied ? '' : 'bad');
}

function currentOrEmptyRules() {
  const rv = state.rulesView;
  return rv.savedRow ? rv.saved : emptyRules(state.folder, { positions: state.folder.positions || [] });
}

function checkImport() {
  const rv = state.rulesView;
  const text = (rv.importText || '').trim();
  rv.errors = [];
  if (!text) {
    rv.importResult = { ok: false, errors: ['Paste a rules file or choose a .json file first.'] };
    renderRules();
    return;
  }
  const v = validateRules(text, validationOptions());
  if (!v.ok) {
    rv.importResult = { ok: false, errors: v.errors };
    renderRules();
    return;
  }
  rv.importResult = {
    ok: true,
    rules: v.rules,
    warnings: v.warnings,
    diff: diffRules(currentOrEmptyRules(), v.rules),
  };
  renderRules();
}

// ---------- History tab ----------

async function loadHistory() {
  $('#main').innerHTML = '<div class="card"><p class="muted">Loading history…</p></div>';
  const [rows, ruleRows] = await Promise.all([
    state.api.select('rules_history', `folder_id=eq.${enc(state.folder.id)}&select=*&order=changed_at.desc,id.desc&limit=10`),
    state.api.select('rules', `folder_id=eq.${enc(state.folder.id)}&select=*`),
  ]);
  const current = ruleRows && ruleRows[0] ? ruleRows[0] : null;
  const entries = (rows || []).map((h, i) => {
    const newer = i === 0 ? (current ? current.rules : null) : rows[i - 1].rules;
    return { ...h, changes: diffRules(h.rules, newer) };
  });
  state.history = { current, entries };
  renderHistory();
}

function renderHistory() {
  const h = state.history;
  const editable = canEdit();
  let html = `<section class="card"><h2>Rule change history — ${esc(state.folder.name)}</h2>
    <p class="hint">The app keeps the last 10 versions of this folder's rules, with who changed them and what changed. ${h.current ? `Current version: ${h.current.version}${h.current.updated_by ? ` (${esc(h.current.updated_by)})` : ''}.` : ''}</p>`;
  if (!h.entries.length) {
    html += '<p class="muted">No saved rules yet, so there is no history.</p>';
  } else {
    for (const e of h.entries) {
      const when = e.changed_at ? new Date(e.changed_at).toLocaleString('en-US', { timeZone: 'America/New_York' }) : '';
      html += `<div class="card" style="margin-bottom:12px;box-shadow:none">
        <div class="toolbar" style="margin:0 0 6px"><strong>Version ${e.version}</strong><span class="muted small">saved by ${esc(e.changed_by || 'unknown')} · replaced ${esc(when)}</span><span class="spacer"></span>${editable ? `<button class="btn small secondary" type="button" data-action="restore-history" data-id="${e.id}">Restore this version</button>` : ''}</div>
        <ul class="diff-list">${e.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      </div>`;
    }
  }
  html += '</section>';
  $('#main').innerHTML = readOnlyBanner() + html;
}

// ---------- Access tab (admin) ----------

async function loadAccess() {
  if (!state.allow.is_admin) {
    $('#main').innerHTML = '<div class="card"><div class="banner bad">Only admins can open this tab.</div></div>';
    return;
  }
  $('#main').innerHTML = '<div class="card"><p class="muted">Loading access…</p></div>';
  const [allowRows, folderRows] = await Promise.all([
    state.api.select('allowlist', 'select=*&order=email.asc'),
    state.api.select('service_types', 'select=*&order=name.asc'),
  ]);
  state.allFolders = folderRows || [];
  state.access = {
    allow: (allowRows || []).map((r) => ({ ...r, folders: [...(r.folders || [])] })),
    expanded: new Set(),
    foldersExpanded: new Set(),
  };
  const tree = buildFolderTree(state.allFolders || []);
  for (const node of tree) state.access.foldersExpanded.add(node.key);
  // Start with every folder that already has ticked service types expanded.
  for (const flat of flattenFolderTree(tree)) {
    for (const row of state.access.allow) {
      if (folderNodeSelectionState(flat.node, row.folders) !== 'none') {
        state.access.expanded.add(`${row.email}|${flat.key}`);
      }
    }
  }
  renderHeader();
  renderAccess();
}

function allowNodeHtml(node, row) {
  const st = folderNodeSelectionState(node, row.folders);
  const openKey = `${row.email}|${node.key}`;
  const expanded = state.access.expanded.has(openKey);
  const count = node.ids.length;
  let html = `<div class="campus-node tree-node" data-campus-node="${esc(openKey)}">
      <div class="campus-row">
        <input type="checkbox" data-change="allow-node" data-email="${esc(row.email)}" data-node="${esc(node.key)}" ${st === 'all' ? 'checked' : ''} aria-label="All ${esc(node.path)} folders">
        <button type="button" class="campus-toggle" data-action="toggle-campus" data-key="${esc(openKey)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-label="Show folders under ${esc(node.path)}">${expanded ? '▾' : '▸'}</button>
        <strong>${esc(node.name)}</strong>
        <span class="muted small">${count} folder${count === 1 ? '' : 's'}</span>
      </div>
      <div class="campus-children${expanded ? '' : ' hidden'}" data-campus-children="${esc(openKey)}">
        ${node.folders
          .map((f) => `<label class="checkbox-line"><input type="checkbox" data-change="allow-folder" data-email="${esc(row.email)}" data-folder="${esc(f.id)}" ${row.folders.includes(f.id) ? 'checked' : ''}> ${esc(f.name)}</label>`)
          .join('')}
        ${node.children.map((child) => allowNodeHtml(child, row)).join('')}
      </div>
    </div>`;
  return html;
}

function campusTreeHtml(row, folders) {
  const tree = buildFolderTree(folders);
  if (!tree.length) return '<span class="muted">No folders yet.</span>';
  return `<div class="campus-tree">${tree.map((node) => allowNodeHtml(node, row)).join('')}</div>`;
}

// Folder checkboxes show a partial state when only some service types under the node are ticked.
function syncCampusIndeterminate() {
  if (!state.access) return;
  const tree = buildFolderTree(state.allFolders || []);
  $$('input[data-change="allow-node"]').forEach((el) => {
    const row = state.access.allow.find((r) => r.email === el.dataset.email);
    const node = findFolderNode(tree, el.dataset.node);
    const st = node && row ? folderNodeSelectionState(node, row.folders) : 'none';
    el.checked = st === 'all';
    el.indeterminate = st === 'some';
  });
}

// Show or hide folder tree rows in the Folders table from the expanded set.
function applyFolderTreeVisibility() {
  const table = $('#foldersTable');
  if (!table || !state.access) return;
  const bodies = new Map();
  $$('tbody[data-tree-node]', table).forEach((el) => bodies.set(el.dataset.treeNode, el));
  const expanded = state.access.foldersExpanded;
  for (const [key, el] of bodies) {
    let visible = true;
    let parent = el.dataset.treeParent || '';
    while (parent) {
      if (!expanded.has(parent)) { visible = false; break; }
      const pEl = bodies.get(parent);
      parent = pEl ? (pEl.dataset.treeParent || '') : '';
    }
    el.classList.toggle('hidden', !visible);
    const btn = el.querySelector('button[data-action="toggle-folder-node"]');
    if (btn) {
      const open = expanded.has(key);
      btn.textContent = open ? '▾' : '▸';
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  }
}

function folderTreeTableHtml(tree, folders) {
  if (!folders.length) {
    return '<tbody><tr><td colspan="8" class="muted">No folders yet. Folders are loaded from Planning Center when a schedule is built.</td></tr></tbody>';
  }
  const parts = [];
  const walk = (nodes, parentKey, depth) => {
    for (const node of nodes) {
      const count = node.ids.length;
      const open = state.access.foldersExpanded.has(node.key);
      let body = `<tbody class="folder-tree-body" data-tree-node="${esc(node.key)}" data-tree-parent="${esc(parentKey)}">
        <tr class="campus-head tree-head"><td colspan="8"><div class="tree-head-row" style="padding-left:${depth * 18}px">
          <button type="button" class="campus-toggle" data-action="toggle-folder-node" data-key="${esc(node.key)}" aria-expanded="${open ? 'true' : 'false'}" aria-label="Show folders under ${esc(node.path)}">${open ? '▾' : '▸'}</button>
          <strong>${esc(node.name)}</strong>
          <span class="muted small">${count} folder${count === 1 ? '' : 's'}${node.campus && node.campus !== node.name ? ` · ${esc(node.campus)}` : ''}</span>
        </div></td></tr>`;
      for (const f of node.folders) {
        const synced = f.last_synced_at ? new Date(f.last_synced_at).toLocaleString('en-US', { timeZone: 'America/New_York' }) : '—';
        const fallbackCampus = node.campus || folderCampus(f);
        body += `<tr class="campus-folder">
          <td><input type="checkbox" data-change="folder-enabled" data-id="${esc(f.id)}" ${f.enabled ? 'checked' : ''} aria-label="Enable ${esc(f.name)}"></td>
          <td>${esc(f.name)}${f.folder_path ? `<div class="muted small">${esc(f.folder_path)}</div>` : ''}</td>
          <td><input type="text" class="campus-input" data-change="folder-campus" data-id="${esc(f.id)}" value="${esc(f.campus || '')}" placeholder="${esc(fallbackCampus)}" aria-label="Campus for ${esc(f.name)}"></td>
          <td><label class="checkbox-line" title="Ignore AV positions (Audio, Video, Lights, Media, Stream)"><input type="checkbox" data-change="folder-ignore-av" data-id="${esc(f.id)}" ${f.ignore_av ? 'checked' : ''} aria-label="Ignore AV positions for ${esc(f.name)}"> Ignore AV</label></td>
          <td><code>${esc(f.id)}</code></td>
          <td>${esc((f.positions || []).join(', ') || '—')}</td>
          <td class="num">${(f.roster || []).length}</td>
          <td class="small muted">${esc(synced)}</td>
        </tr>`;
      }
      body += '</tbody>';
      parts.push(body);
      walk(node.children, node.key, depth + 1);
    }
  };
  walk(tree, '', 0);
  return parts.join('');
}

function groupedFolderOptionsHtml(groups, selected, placeholder) {
  let html = placeholder ? `<option value="">${esc(placeholder)}</option>` : '';
  for (const group of groups) {
    html += `<optgroup label="${esc(group.label)}">${group.options
      .map((o) => `<option value="${esc(o.value)}" ${String(selected) === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`)
      .join('')}</optgroup>`;
  }
  return html;
}

function renderAccess() {
  const a = state.access;
  if (!a) return;
  const folders = state.allFolders || [];
  const tree = buildFolderTree(folders);
  let html = `<section class="card"><h2>Folders (Planning Center service types)</h2>
    <p class="hint">Folders follow the Planning Center folder tree: campus folders at the top, subfolders inside, then service types. Turned-on service types appear in the folder dropdown. The roster and positions refresh when a schedule is built. The campus field is a fallback for ordering and for folders Planning Center has no campus on; leave it blank to use Planning Center. Ignore AV hides AV positions (Audio, Video, Lights, Media, Stream) for that folder: they are left out of the schedule table, conflicts, workload, rules and builds. Leave it off for folders that schedule AV themselves.</p>
    <div class="table-wrap"><table class="plain" id="foldersTable"><thead><tr><th>On</th><th>Folder</th><th>Campus</th><th>Ignore AV</th><th>Service type id</th><th>Positions found</th><th>Roster</th><th>Last synced</th></tr></thead>${folderTreeTableHtml(tree, folders)}</table></div></section>`;

  html += `<section class="card"><h2>Allowlist</h2>
    <p class="hint">Only these emails can see anything after Google sign-in. Give each leader a home folder (editable if editor) and the folders they may view. A folder checkbox ticks or clears every service type under it, including subfolders; a partial mark shows when only some are ticked. Other folders stay read-only: editors edit their home folder only, and viewers are read-only everywhere.</p>
    <div class="table-wrap"><table><thead><tr><th>Email</th><th>Role</th><th>Admin</th><th>Folders they can see</th><th>Home folder</th><th>Active</th><th></th></tr></thead><tbody>`;
  for (const row of a.allow) {
    const pool = row.folders.length ? new Set([...row.folders, row.home_folder].filter(Boolean)) : null;
    const groups = treeSelectGroups(tree, pool ? { filter: (id) => pool.has(id) } : {});
    const optionCount = groups.reduce((n, g) => n + g.options.length, 0);
    const homeOptions = groupedFolderOptionsHtml(groups, row.home_folder || '', optionCount ? 'First enabled folder' : 'Tick folders first');
    html += `<tr data-allow-row="${esc(row.email)}">
      <td><strong>${esc(row.email)}</strong></td>
      <td><select data-change="allow-field" data-email="${esc(row.email)}" data-field="role">
        <option value="editor" ${row.role === 'editor' ? 'selected' : ''}>Editor</option>
        <option value="viewer" ${row.role === 'viewer' ? 'selected' : ''}>Viewer</option>
      </select></td>
      <td><input type="checkbox" data-change="allow-field" data-email="${esc(row.email)}" data-field="is_admin" ${row.is_admin ? 'checked' : ''}></td>
      <td>${campusTreeHtml(row, folders)}</td>
      <td><select data-change="allow-field" data-email="${esc(row.email)}" data-field="home_folder">${homeOptions}</select></td>
      <td><input type="checkbox" data-change="allow-field" data-email="${esc(row.email)}" data-field="active" ${row.active ? 'checked' : ''}></td>
      <td style="white-space:nowrap">
        <button class="btn small" type="button" data-action="save-allow" data-email="${esc(row.email)}">Save</button>
        <button class="btn small danger" type="button" data-action="delete-allow" data-email="${esc(row.email)}">Remove</button>
      </td>
    </tr>`;
  }
  html += '</tbody></table></div>';
  html += `<h3>Add a leader</h3>
    <div class="toolbar">
      <input type="email" id="newAllowEmail" placeholder="name@example.com" aria-label="New leader email">
      <select id="newAllowRole" aria-label="New leader role"><option value="editor">Editor</option><option value="viewer">Viewer</option></select>
      <label class="checkbox-line"><input type="checkbox" id="newAllowAdmin"> Admin</label>
      <button class="btn" type="button" data-action="add-allow">Add to allowlist</button>
    </div>
    <p class="hint">After adding, tick the folders they can see, choose their home folder and press Save on their row. Only ticked folders can be the home folder.</p>
  </section>
  <footer class="page-foot">Admins can see every folder and manage the allowlist. Folders not in a leader's list are hidden from them. Only the home folder of an editor is editable; all other folders stay read-only.</footer>`;
  $('#main').innerHTML = html;
  applyFolderTreeVisibility();
  syncCampusIndeterminate();
}

// ---------- Event handlers ----------

async function onClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (state.busy && (action === 'run-schedule' || action === 'push-pco' || action === 'undo-push' || action === 'delete-proposal')) return;
  try {
    // Schedule
    if (action === 'sched-mode') {
      state.schedMode = el.dataset.mode === 'pco' ? 'pco' : 'proposed';
      renderSchedule();
      return;
    }
    if (action === 'run-schedule') {
      if (!canEdit()) {
        toast(RUN_FORBIDDEN_MESSAGE, 'bad');
        return;
      }
      const key = `${state.folder.id}|${state.month}`;
      if (state.run && state.run.phase === 'building' && state.run.key === key) return;
      const guard = runGuard(state.sched && state.sched.row);
      if (guard.needsConfirm && !confirm(guard.message)) return;
      await startRun();
      return;
    }
    if (action === 'restore-schedule-version') {
      if (!canEdit()) return;
      const id = String(el.dataset.id);
      const h = (state.scheduleHistory || []).find((x) => String(x.id) === id);
      if (!h) return;
      if (!confirm('Restore this earlier proposal? The current version is kept under Previous versions.')) return;
      await state.api.upsert('schedules', {
        folder_id: state.folder.id,
        month: state.month,
        data: h.data,
        generated_at: h.generated_at || new Date().toISOString(),
        generated_by: h.generated_by || state.email,
        manual_edits: h.manual_edits != null ? h.manual_edits : null,
        updated_at: new Date().toISOString(),
      }, 'folder_id,month');
      await loadSchedule();
      toast('Restored the earlier proposal.');
      return;
    }
    if (action === 'go-rules') {
      state.tab = 'rules';
      await showTab();
      return;
    }
    if (action === 'copy-table') {
      const s = state.sched;
      const text = scheduleToText(s.data, s.schedule);
      try {
        await navigator.clipboard.writeText(text);
        toast('Copied the schedule table.');
      } catch (err) {
        const ta = $('#copyArea');
        if (ta) {
          ta.focus();
          ta.select();
          toast('Select the text in the copy-ready box and copy it.', 'bad');
        }
      }
      return;
    }
    if (action === 'save-schedule') {
      const s = state.sched;
      if (!canEdit()) return;
      await state.api.update('schedules', `folder_id=eq.${enc(state.folder.id)}&month=eq.${enc(state.month)}`, {
        manual_edits: s.schedule,
        updated_at: new Date().toISOString(),
      });
      s.row.manual_edits = clone(s.schedule);
      s.dirty = false;
      updateScheduleResults();
      toast('Schedule changes saved.');
      return;
    }
    if (action === 'reset-schedule') {
      if (!canEdit()) return;
      await state.api.update('schedules', `folder_id=eq.${enc(state.folder.id)}&month=eq.${enc(state.month)}`, { manual_edits: null });
      await loadSchedule();
      toast('Reset to the generated proposal.');
      return;
    }
    if (action === 'delete-proposal') {
      const s = state.sched;
      if (!canEdit() || !s || !s.row) return;
      if (!confirm('Delete this proposal?')) return;
      await state.api.delete('schedules', `folder_id=eq.${enc(state.folder.id)}&month=eq.${enc(state.month)}`);
      state.pushResult = null;
      await loadSchedule();
      toast('Proposal deleted. Planning Center was not changed.');
      return;
    }
    if (action === 'push-pco') {
      const s = state.sched;
      if (!canEdit() || !s || !s.row) return;
      const key = `${state.folder.id}|${state.month}`;
      if (state.pushKey === key) return;
      const guard = pushGuard(state.allow, state.folder.id, (state.allFolders && state.allFolders.length) ? state.allFolders : allowedFolders());
      if (!guard.allowed) {
        toast(guard.message || 'Only your home campus can be pushed to Planning Center.', 'bad');
        return;
      }
      const monthGuard = pushMonthGuard(state.month);
      if (!monthGuard.allowed) {
        toast(monthGuard.message, 'bad');
        return;
      }
      const counts = pushCounts(s.data, s.schedule);
      if (!counts.people) {
        toast(PUSH_EMPTY_MESSAGE, 'bad');
        return;
      }
      state.pushKey = key;
      state.pushResult = null;
      const pushAction = 'push';
      const checkRecord = createActionRecord({
        action: pushAction,
        phase: 'check',
        folderId: state.folder.id,
        folderName: state.folder.name,
        month: state.month,
        startedAt: Date.now(),
        people: counts.people,
        baseline: baselineFromRow(s.row),
      });
      putBusy(checkRecord);
      renderSchedule();
      try {
        if (s.dirty) {
          await state.api.update('schedules', `folder_id=eq.${enc(state.folder.id)}&month=eq.${enc(state.month)}`, {
            manual_edits: clone(s.schedule),
            updated_at: new Date().toISOString(),
          });
          s.row.manual_edits = clone(s.schedule);
          s.dirty = false;
        }
        // 1. Check names in Planning Center before asking to push.
        const check = await callPushFunction({ folderId: state.folder.id, month: state.month, action: 'check' });
        if (!check || !check.ok) {
          clearBusy();
          state.pushKey = '';
          state.pushResult = { key, resp: check || { ok: false } };
          if (key === `${state.folder.id}|${state.month}`) await loadSchedule();
          const checkView = pushStateView(check || { ok: false });
          showFinishOverlay(checkView.message, 'error');
          toast(checkView.message, 'bad');
          return;
        }
        // Names are checked. Hide the mask while the leader picks names or confirms.
        clearBusy();
        hideOverlay();
        // 2. If two or more people share a name, let the leader pick one.
        let picks = {};
        const ambiguous = Array.isArray(check.ambiguous) ? check.ambiguous : [];
        if (ambiguous.length) {
          const chosen = await askAmbiguousPicks(ambiguous);
          if (!chosen) {
            state.pushKey = '';
            if (key === `${state.folder.id}|${state.month}`) renderSchedule();
            return;
          }
          picks = chosen;
        }
        // 3. Confirm with every person and their plan date.
        const groups = pushConfirmGroups(s.data, s.schedule);
        if (!confirm(pushConfirmText({ people: counts.people, plans: counts.plans, campus: guard.campus, groups }))) {
          state.pushKey = '';
          if (key === `${state.folder.id}|${state.month}`) renderSchedule();
          return;
        }
        // 4. Push: add only. The chosen names go with the request.
        const sendRecord = createActionRecord({
          action: pushAction,
          phase: 'sending',
          folderId: state.folder.id,
          folderName: state.folder.name,
          month: state.month,
          startedAt: Date.now(),
          people: counts.people,
          baseline: baselineFromRow(s.row),
        });
        putBusy(sendRecord);
        renderSchedule();
        const resp = await callPushFunction({ folderId: state.folder.id, month: state.month, action: 'push', picks });
        clearBusy();
        state.pushKey = '';
        state.pushResult = { key, resp };
        if (key === `${state.folder.id}|${state.month}`) await loadSchedule();
        const view = pushStateView(resp);
        showFinishOverlay(view.message, view.ok ? 'done' : 'error');
        toast(view.message, view.ok ? '' : 'bad');
      } catch (err) {
        console.error('push to Planning Center failed', err);
        clearBusy();
        state.pushKey = '';
        state.pushResult = { key, resp: { ok: false } };
        if (key === `${state.folder.id}|${state.month}`) renderSchedule();
        showFinishOverlay('Could not push the proposal to Planning Center. Try again in a minute.', 'error');
        toast('Could not push the proposal to Planning Center. Try again in a minute.', 'bad');
      }
      return;
    }
    if (action === 'undo-push') {
      const s = state.sched;
      if (!canEdit() || !s || !s.row) return;
      const key = `${state.folder.id}|${state.month}`;
      if (state.pushKey === key) return;
      const guard = pushGuard(state.allow, state.folder.id, (state.allFolders && state.allFolders.length) ? state.allFolders : allowedFolders());
      if (!guard.allowed) {
        toast(guard.message || 'Only your home campus can be pushed to Planning Center.', 'bad');
        return;
      }
      const undoList = (s.row.push_summary && Array.isArray(s.row.push_summary.added_members)) ? s.row.push_summary.added_members : [];
      if (!undoList.length) {
        toast(UNDO_NOTHING_MESSAGE, 'bad');
        return;
      }
      if (!confirm(undoConfirmText(undoList))) return;
      const undoRecord = createActionRecord({
        action: 'undo',
        phase: 'sending',
        folderId: state.folder.id,
        folderName: state.folder.name,
        month: state.month,
        startedAt: Date.now(),
        people: undoList.length,
        baseline: baselineFromRow(s.row),
      });
      state.pushKey = key;
      state.pushResult = null;
      putBusy(undoRecord);
      renderSchedule();
      try {
        const resp = await callPushFunction({ folderId: state.folder.id, month: state.month, action: 'undo' });
        clearBusy();
        state.pushKey = '';
        state.pushResult = { key, resp };
        if (key === `${state.folder.id}|${state.month}`) await loadSchedule();
        const view = undoStateView(resp);
        showFinishOverlay(view.message, view.ok ? 'done' : 'error');
        toast(view.message, view.ok ? '' : 'bad');
      } catch (err) {
        console.error('undo push failed', err);
        clearBusy();
        state.pushKey = '';
        state.pushResult = { key, resp: { ok: false, action: 'undo' } };
        if (key === `${state.folder.id}|${state.month}`) renderSchedule();
        showFinishOverlay(UNDO_FAILED_MESSAGE, 'error');
        toast(UNDO_FAILED_MESSAGE, 'bad');
      }
      return;
    }

    // Rules
    if (action === 'save-rules') {
      if (!canEdit()) return;
      await saveRules(state.rulesView.edit);
      return;
    }
    if (action === 'save-categories') {
      if (!canEdit()) return;
      await saveCategories();
      return;
    }
    if (action === 'start-ai') {
      await startWithAi();
      return;
    }
    if (action === 'add-pair') {
      const rv = state.rulesView;
      rv.edit.pairs = rv.edit.pairs || [];
      rv.edit.pairs.push({ people: ['', ''], rule: 'never_together', note: '' });
      renderRules();
      return;
    }
    if (action === 'remove-pair') {
      state.rulesView.edit.pairs.splice(Number(el.dataset.index), 1);
      renderRules();
      return;
    }
    if (action === 'add-position-rule') {
      const rv = state.rulesView;
      rv.edit.positionRules = rv.edit.positionRules || [];
      rv.edit.positionRules.push({ rule: 'never_same_sunday', positions: ['', ''], note: '' });
      renderRules();
      return;
    }
    if (action === 'remove-position-rule') {
      state.rulesView.edit.positionRules.splice(Number(el.dataset.index), 1);
      renderRules();
      return;
    }
    if (action === 'add-replacement') {
      const rv = state.rulesView;
      rv.edit.replacements = rv.edit.replacements || [];
      rv.edit.replacements.push({ for: '', by: '', position: '', when: 'when_available', maxPerMonth: 1, note: '' });
      renderRules();
      return;
    }
    if (action === 'remove-replacement') {
      state.rulesView.edit.replacements.splice(Number(el.dataset.index), 1);
      renderRules();
      return;
    }
    if (action === 'add-preference') {
      const rv = state.rulesView;
      rv.edit.preferences = rv.edit.preferences || [];
      rv.edit.preferences.push({ person: '', position: '', preference: 'avoid', note: '' });
      renderRules();
      return;
    }
    if (action === 'remove-preference') {
      state.rulesView.edit.preferences.splice(Number(el.dataset.index), 1);
      renderRules();
      return;
    }
    if (action === 'add-person') {
      const name = el.dataset.name;
      const rv = state.rulesView;
      if (!rv.edit.people[name]) rv.edit.people[name] = { onTeam: false };
      rv.searchQuery = '';
      renderRules();
      toast(`Added ${name}. Add them to this team in Planning Center so they show up automatically next time.`);
      return;
    }
    if (action === 'remove-pending') {
      const name = el.dataset.name;
      const rv = state.rulesView;
      if (rv.edit.people[name]) delete rv.edit.people[name];
      renderRules();
      return;
    }
    if (action === 'check-import') {
      checkImport();
      return;
    }
    if (action === 'confirm-import') {
      const rv = state.rulesView;
      if (!rv.importResult || !rv.importResult.ok) return;
      await saveRules(rv.importResult.rules);
      return;
    }
    if (action === 'cancel-import') {
      const rv = state.rulesView;
      rv.importResult = null;
      rv.importText = '';
      renderRules();
      return;
    }

    // History
    if (action === 'restore-history') {
      if (!canEdit()) return;
      const entry = state.history.entries.find((x) => String(x.id) === String(el.dataset.id));
      if (!entry) return;
      const v = validateRules(migrateRules(entry.rules, state.folder), validationOptions());
      if (!v.ok) {
        toast('That old version cannot be restored: ' + v.errors[0], 'bad');
        return;
      }
      await state.api.upsert('rules', { folder_id: state.folder.id, rules: v.rules, updated_by: state.email }, 'folder_id');
      toast(`Restored version ${entry.version} as a new version.`);
      await loadHistory();
      return;
    }

    // Access
    if (action === 'toggle-campus') {
      const key = el.dataset.key;
      const s = state.access.expanded;
      const willOpen = !s.has(key);
      if (willOpen) s.add(key);
      else s.delete(key);
      const node = el.closest('[data-campus-node]');
      const children = node ? node.querySelector('[data-campus-children]') : null;
      if (children) children.classList.toggle('hidden', !willOpen);
      el.textContent = willOpen ? '▾' : '▸';
      el.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      return;
    }
    if (action === 'toggle-folder-node') {
      const key = el.dataset.key;
      const s = state.access.foldersExpanded;
      if (s.has(key)) s.delete(key);
      else s.add(key);
      applyFolderTreeVisibility();
      return;
    }
    if (action === 'save-allow') {
      const row = state.access.allow.find((r) => r.email === el.dataset.email);
      if (!row) return;
      await state.api.upsert(
        'allowlist',
        { email: row.email, role: row.role, is_admin: !!row.is_admin, folders: row.folders, home_folder: row.home_folder || null, active: !!row.active },
        'email'
      );
      toast(`Saved ${row.email}.`);
      return;
    }
    if (action === 'delete-allow') {
      const email = el.dataset.email;
      if (!confirm(`Remove ${email} from the allowlist? They will see nothing after their next sign-in.`)) return;
      await state.api.delete('allowlist', `email=eq.${enc(email)}`);
      await loadAccess();
      toast(`Removed ${email}.`);
      return;
    }
    if (action === 'add-allow') {
      const emailEl = $('#newAllowEmail');
      const email = (emailEl.value || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        toast('Enter a valid email address.', 'bad');
        return;
      }
      if (state.access.allow.some((r) => r.email === email)) {
        toast('That email is already on the allowlist.', 'bad');
        return;
      }
      const row = {
        email,
        role: $('#newAllowRole').value || 'editor',
        is_admin: $('#newAllowAdmin').checked,
        folders: [],
        home_folder: null,
        active: true,
      };
      await state.api.upsert('allowlist', row, 'email');
      await loadAccess();
      toast(`Added ${email}. Now pick their folders and press Save on their row.`);
      return;
    }
  } catch (err) {
    console.error(err);
    toast('Something went wrong. Try again in a minute.', 'bad');
  }
}

async function onChange(e) {
  const el = e.target;
  const change = el.dataset.change;
  if (!change) return;
  try {
    if (change === 'schedule-month') {
      const v = el.value;
      if (!/^\d{4}-\d{2}$/.test(v)) return;
      if (isPastMonth(v)) {
        el.value = state.month;
        toast(PAST_MONTH_PICK_MESSAGE, 'bad');
        return;
      }
      state.month = v;
      if (state.run && state.run.phase === 'building') {
        state.runToken = (state.runToken || 0) + 1;
        state.run = null;
        clearBusy();
        hideOverlay();
      }
      renderHeader();
      await loadSchedule();
      queueNeighbourPlanPrefetch();
      return;
    }

    if (change === 'show-av') {
      state.showAv = !!el.checked;
      if (state.tab === 'schedule' && state.sched) renderSchedule();
      return;
    }

    if (change === 'position-category') {
      const rv = state.rulesView;
      if (!rv || !canEdit()) return;
      rv.categories = { ...(rv.categories || {}), [el.dataset.position]: el.value };
      updateCategoriesDirty();
      return;
    }

    if (change === 'slot') {
      const s = state.sched;
      if (!canEdit() || !s || !s.row) return;
      const { row, pos, slot } = el.dataset;
      if (!s.schedule[row]) s.schedule[row] = {};
      const arr = (s.schedule[row][pos] || []).slice();
      while (arr.length < Number(slot) + 1) arr.push('');
      arr[Number(slot)] = el.value;
      s.schedule[row][pos] = arr.filter(Boolean);
      s.dirty = true;
      updateScheduleResults();
      return;
    }

    if (change === 'default-rule') {
      const rv = state.rulesView;
      if (!canEdit()) return;
      rv.edit.defaults = rv.edit.defaults || { frequency: DEFAULT_FREQUENCY, noBackToBack: true };
      if (el.dataset.field === 'frequency') rv.edit.defaults.frequency = el.value;
      if (el.dataset.field === 'noBackToBack') rv.edit.defaults.noBackToBack = el.checked;
      renderRules();
      return;
    }

    if (change === 'person-field') {
      const rv = state.rulesView;
      if (!canEdit()) return;
      const name = el.dataset.person;
      const field = el.dataset.field;
      const rule = rv.edit.people[name] ? { ...rv.edit.people[name] } : {};
      if (field === 'frequency') {
        if (el.value) rule.frequency = el.value;
        else delete rule.frequency;
      } else if (field === 'maxPerMonth') {
        if (el.value) rule.maxPerMonth = Number(el.value);
        else delete rule.maxPerMonth;
      } else if (field === 'priority' || field === 'exemptRest') {
        if (el.checked) rule[field] = true;
        else delete rule[field];
      } else if (field === 'defaultPosition') {
        if (el.value) rule.defaultPosition = el.value;
        else delete rule.defaultPosition;
      }
      rv.edit.people[name] = rule;
      if (field === 'frequency') renderRules();
      else updateRulesDirty();
      return;
    }

    if (change === 'share') {
      const rv = state.rulesView;
      if (!canEdit()) return;
      const name = el.dataset.person;
      const other = el.dataset.other;
      const rule = rv.edit.people[name] ? { ...rv.edit.people[name] } : {};
      const list = new Set(rule.cannotShareSundayWith || []);
      if (el.checked) list.add(other);
      else list.delete(other);
      if (list.size) rule.cannotShareSundayWith = [...list];
      else delete rule.cannotShareSundayWith;
      rv.edit.people[name] = rule;
      renderRules();
      return;
    }

    if (change === 'pair-field') {
      const rv = state.rulesView;
      const i = Number(el.dataset.index);
      const p = rv.edit.pairs[i];
      if (!p) return;
      const field = el.dataset.field;
      if (field === 'rule') p.rule = el.value;
      else {
        p.people = [p.people[0] || '', p.people[1] || ''];
        p.people[field === 'a' ? 0 : 1] = el.value;
      }
      updateRulesDirty();
      return;
    }

    if (change === 'position-rule-field') {
      const rv = state.rulesView;
      const i = Number(el.dataset.index);
      const p = rv.edit.positionRules[i];
      if (!p) return;
      const field = el.dataset.field;
      if (field === 'rule') p.rule = el.value;
      else {
        p.positions = [p.positions[0] || '', p.positions[1] || ''];
        p.positions[field === 'pa' ? 0 : 1] = el.value;
      }
      updateRulesDirty();
      return;
    }

    if (change === 'replacement-field') {
      const rv = state.rulesView;
      const r = rv.edit.replacements[Number(el.dataset.index)];
      if (!r) return;
      const field = el.dataset.field;
      r[field] = field === 'maxPerMonth' ? Number(el.value) : el.value;
      updateRulesDirty();
      return;
    }

    if (change === 'preference-field') {
      const rv = state.rulesView;
      const p = rv.edit.preferences[Number(el.dataset.index)];
      if (!p) return;
      p[el.dataset.field] = el.value;
      updateRulesDirty();
      return;
    }

    if (change === 'import-file') {
      const rv = state.rulesView;
      const file = el.files && el.files[0];
      if (!file) return;
      const text = await file.text();
      rv.importText = text;
      const ta = $('#importText');
      if (ta) ta.value = text;
      rv.importResult = null;
      const box = $('#importResultBox');
      if (box) box.innerHTML = '';
      toast(`Loaded ${file.name}. Press Check file.`);
      return;
    }

    if (change === 'folder-enabled') {
      const id = el.dataset.id;
      await state.api.update('service_types', `id=eq.${enc(id)}`, { enabled: el.checked });
      const f = state.allFolders.find((x) => x.id === id);
      if (f) f.enabled = el.checked;
      if (state.folder && state.folder.id === id) state.folder.enabled = el.checked;
      renderHeader();
      toast(`${f ? f.name : 'Folder'} ${el.checked ? 'turned on' : 'turned off'}.`);
      return;
    }

    if (change === 'folder-campus') {
      const id = el.dataset.id;
      const value = el.value.trim();
      await state.api.update('service_types', `id=eq.${enc(id)}`, { campus: value });
      const f = state.allFolders.find((x) => x.id === id);
      if (f) f.campus = value;
      if (state.folder && state.folder.id === id) state.folder.campus = value;
      renderAccess();
      toast(value ? `Campus for ${f ? f.name : 'folder'} set to ${value}.` : `Campus for ${f ? f.name : 'folder'} now comes from its name.`);
      return;
    }

    if (change === 'folder-ignore-av') {
      const id = el.dataset.id;
      const value = !!el.checked;
      await state.api.update('service_types', `id=eq.${enc(id)}`, { ignore_av: value });
      const f = state.allFolders.find((x) => x.id === id);
      if (f) f.ignore_av = value;
      if (state.folder && state.folder.id === id) {
        state.folder.ignore_av = value;
        state.showAv = !value;
      }
      toast(`${f ? f.name : 'Folder'}: AV positions ${value ? 'ignored' : 'included'}.`);
      return;
    }

    if (change === 'allow-field') {
      const row = state.access.allow.find((r) => r.email === el.dataset.email);
      if (!row) return;
      const field = el.dataset.field;
      if (field === 'role') row.role = el.value;
      else if (field === 'home_folder') row.home_folder = el.value || null;
      else row[field] = el.checked;
      return;
    }

    if (change === 'allow-folder') {
      const row = state.access.allow.find((r) => r.email === el.dataset.email);
      if (!row) return;
      const fid = el.dataset.folder;
      const set = new Set(row.folders || []);
      if (el.checked) set.add(fid);
      else set.delete(fid);
      row.folders = [...set];
      renderAccess();
      return;
    }

    if (change === 'allow-node') {
      const row = state.access.allow.find((r) => r.email === el.dataset.email);
      if (!row) return;
      const node = findFolderNode(buildFolderTree(state.allFolders || []), el.dataset.node);
      if (!node) return;
      row.folders = toggleFolderNodeSelection(row.folders || [], node, el.checked);
      renderAccess();
      return;
    }
  } catch (err) {
    console.error(err);
    toast('Something went wrong. Try again in a minute.', 'bad');
  }
}

function onInput(e) {
  const el = e.target;
  const input = el.dataset.input;
  if (!input) return;
  const rv = state.rulesView;
  if (!rv) return;
  if (input === 'person-ignore') {
    const name = el.dataset.person;
    const rule = rv.edit.people[name] ? { ...rv.edit.people[name] } : {};
    const list = el.value.split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) rule.ignoreOtherAssignments = list;
    else delete rule.ignoreOtherAssignments;
    rv.edit.people[name] = rule;
    updateRulesDirty();
    return;
  }
  if (input === 'person-note') {
    const name = el.dataset.person;
    const rule = rv.edit.people[name] ? { ...rv.edit.people[name] } : {};
    if (el.value.trim()) rule.note = el.value;
    else delete rule.note;
    rv.edit.people[name] = rule;
    updateRulesDirty();
    return;
  }
  if (input === 'pair-note') {
    const p = rv.edit.pairs[Number(el.dataset.index)];
    if (p) p.note = el.value;
    updateRulesDirty();
    return;
  }
  if (input === 'position-rule-note') {
    const p = rv.edit.positionRules[Number(el.dataset.index)];
    if (p) p.note = el.value;
    updateRulesDirty();
    return;
  }
  if (input === 'preference-note') {
    const p = rv.edit.preferences[Number(el.dataset.index)];
    if (p) p.note = el.value;
    updateRulesDirty();
    return;
  }
  if (input === 'preference-field-text') return;
  if (input === 'person-search') {
    rv.searchQuery = el.value;
    const box = $('#personSearchResults');
    if (box) box.innerHTML = searchResultsHtml();
    return;
  }
  if (input === 'import-text') {
    rv.importText = el.value;
    rv.importResult = null;
    const box = $('#importResultBox');
    if (box) box.innerHTML = '';
  }
}

// ---------- Boot ----------

async function boot() {
  if (!CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_ANON_KEY) {
    gate(setupHtml());
    return;
  }
  state.api = new SupabaseClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
  state.api.captureRedirect();
  state.api.loadSession();
  const authError = state.api.takeAuthError();
  if (!state.api.session) {
    gate(signInHtml(authError ? 'Could not sign in. Try again.' : ''));
    wireGate();
    return;
  }
  try {
    const session = await state.api.ensureSession();
    if (!session) {
      gate(signInHtml(authError ? 'Could not sign in. Try again.' : ''));
      wireGate();
      return;
    }
    const user = await state.api.user();
    if (!user || !user.email) {
      await state.api.signOut();
      gate(signInHtml('Could not read your Google account email. Sign in again.'));
      wireGate();
      return;
    }
    state.email = String(user.email).toLowerCase();
    const rows = await state.api.select('allowlist', `email=eq.${enc(state.email)}&active=eq.true&select=*`);
    if (!rows || !rows.length) {
      gate(notAllowedHtml());
      wireGate();
      return;
    }
    state.allow = rows[0];
    state.allFolders = (await state.api.select('service_types', 'select=*&order=name.asc')) || [];
    const allowed = allowedFolders();
    if (!allowed.length) {
      gate(`<h1>No folders yet</h1><p>Your account is on the allowlist, but no folders are assigned yet. Ask Will to add a folder to your allowlist row in the Access tab.</p><div class="g-actions"><button class="btn secondary" id="gateSignOut" type="button">Sign out</button></div>`);
      wireGate();
      return;
    }
    state.month = defaultScheduleMonth();
    const params = new URLSearchParams(location.search);
    if (params.get('month') && /^\d{4}-\d{2}$/.test(params.get('month'))) state.month = params.get('month');
    if (params.get('tab')) state.tab = params.get('tab');
    const home = allowed.find((f) => f.id === homeFolderId()) || allowed[0];
    state.folder = home;
    if (params.get('folder') && allowed.some((f) => f.id === params.get('folder'))) {
      state.folder = allowed.find((f) => f.id === params.get('folder'));
    }
    try { parseMonth(state.month); } catch (e) { state.month = defaultScheduleMonth(); }
    // A past month from a link is ignored: the page opens on the next upcoming month.
    if (isPastMonth(state.month)) state.month = defaultScheduleMonth();
    // If an action was running when the page was left, open on that folder and
    // month so the result can be shown when it is found.
    const savedAction = readRunningAction(overlayStorage());
    if (savedAction) {
      const savedFolder = allowed.find((f) => f.id === savedAction.folderId);
      if (savedFolder && /^\d{4}-\d{2}$/.test(savedAction.month) && !isPastMonth(savedAction.month)) {
        state.folder = savedFolder;
        state.month = savedAction.month;
        state.tab = 'schedule';
      }
    }
    showApp();
    initShell();
    await showTab();
    queueInitialPlanPrefetch();
    await recoverRunningAction();
  } catch (err) {
    console.error(err);
    gate(`<h1>Could not open the app</h1><p>Try again in a minute.</p><div class="g-actions"><button class="btn" id="gateRetry" type="button">Try again</button></div>`);
    wireGate();
  }
}

boot();
