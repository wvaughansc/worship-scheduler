// Round 7: live Planning Center plans on page open through the month-plans
// Edge Function. Shared plan mapping, auth, caching, empty month, stale checks,
// silent fallback when the function is missing, and no proposal creation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPlanRecord,
  plansForMonthRecords,
  statusWord,
  isDeclinedStatus,
} from '../supabase/functions/_shared/plan-mapping.js';
import {
  handleMonthPlans,
  canViewFolder,
  resetPcoTokenCache,
} from '../supabase/functions/_shared/month-plans.js';
import {
  NO_PLANS_MESSAGE,
  NOT_REFRESHED_NOTE,
  LOADING_PLANS_MESSAGE,
  PLANS_FETCH_FAILED_MESSAGE,
  PLAN_STALE_MS,
  needsPlanRefresh,
  planRefreshResult,
  scheduleBoxState,
  scheduleTableModel,
} from '../engine/schedule-view.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function fixture() {
  const people = [
    { id: 'p1', attributes: { full_name: 'Will Vaughan' } },
    { id: 'p2', attributes: { full_name: 'Max Borden' } },
    { id: 'p3', attributes: { full_name: 'Chris Davis' } },
    { id: 'p4', attributes: { full_name: 'Sam Shadow' } },
  ];
  const plans = [
    { id: 'pl1', attributes: { sort_date: '2026-12-06T14:00:00Z', title: 'December 6' } },
  ];
  const times = [
    { id: 't1', attributes: { starts_at: '2026-12-06T14:00:00Z', ends_at: '2026-12-06T15:00:00Z', time_type: 'service', name: '9am' } },
  ];
  const team = [
    { id: 'tm1', attributes: { name: 'Will Vaughan', team_position_name: 'Worship Leader', team_name: 'Band', status: 'C' }, relationships: { person: { data: { id: 'p1' } } } },
    { id: 'tm2', attributes: { name: 'Max Borden', team_position_name: 'Keys', team_name: 'Band', status: 'U' }, relationships: { person: { data: { id: 'p2' } } } },
    { id: 'tm3', attributes: { name: 'Chris Davis', team_position_name: 'Drums', team_name: 'Band', status: 'D' }, relationships: { person: { data: { id: 'p3' } } } },
    { id: 'tm4', attributes: { name: 'Sam Shadow', team_position_name: 'Keys (Shadow)', team_name: 'Band', status: 'C' }, relationships: { person: { data: { id: 'p4' } } } },
  ];
  return { people, plans, times, team };
}

function mockServer({ email = 'leader@example.com', allow = [], data = fixture() } = {}) {
  const calls = [];
  const jsonRes = (body, status = 200) =>
    new Response(body == null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body, headers: init.headers || {} });
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes(allow);
    if (u === 'https://pco.test/oauth/token') return jsonRes({ access_token: 'tok-1', expires_in: 3600 });
    if (u.startsWith('https://pco.test/services/v2/people')) return jsonRes({ data: data.people });
    if (u.includes('/service_types/st1/plans?')) return jsonRes({ data: data.plans });
    if (u.includes('/plans/pl1/plan_times')) return jsonRes({ data: data.times });
    if (u.includes('/plans/pl1/team_members')) return jsonRes({ data: data.team });
    if (u.startsWith('https://proj.test/rest/v1/schedule_plans')) return jsonRes(null, 201);
    return jsonRes({ error: 'not found' }, 404);
  };
  return { calls, fetchImpl };
}

const ENV = {
  SUPABASE_URL: 'https://proj.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  PCO_CLIENT_ID: 'pco-id',
  PCO_CLIENT_SECRET: 'pco-secret',
  PCO_API_BASE: 'https://pco.test/services/v2',
};

function request(folderId = 'st1', month = '2026-12') {
  return new Request('https://proj.test/functions/v1/month-plans', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId, month }),
  });
}

const viewerAllow = () => [
  { email: 'leader@example.com', role: 'viewer', is_admin: false, folders: ['st1'], active: true },
];

// ---------- 1. Shared plan mapping matches sync output shape ----------

test('plan mapping: shared buildPlanRecord matches the sync schedule_plans shape', () => {
  const data = fixture();
  const names = new Map(data.people.map((p) => [p.id, p.attributes.full_name]));
  // Sync keeps every member; the page hides declined and shadow entries.
  const sync = buildPlanRecord({
    id: 'pl1',
    date: '2026-12-06',
    title: 'December 6',
    times: [{ startsAt: '2026-12-06T14:00:00Z', endsAt: '2026-12-06T15:00:00Z', timeType: 'service', name: '9am' }],
    memberRows: data.team,
    personNameById: names,
  });
  assert.deepEqual(Object.keys(sync.record), ['id', 'date', 'title', 'times', 'members']);
  assert.equal(sync.record.members.length, 4, 'sync keeps all team members');
  assert.deepEqual(Object.keys(sync.record.members[0]), ['name', 'pcoName', 'personId', 'position', 'teamName', 'status', 'statusRaw']);
  assert.equal(sync.record.members[0].status, 'confirmed');
  assert.equal(sync.record.members[1].status, 'unconfirmed');
  assert.equal(sync.record.members[2].status, 'declined');
  assert.equal(sync.record.members[3].position, 'Keys (Shadow)');
  assert.deepEqual(sync.positionsByPerson.get('p1'), ['Worship Leader']);

  // month-plans skips declined and shadow entries; the kept shape is identical.
  const live = buildPlanRecord({
    id: 'pl1',
    date: '2026-12-06',
    title: 'December 6',
    times: sync.record.times,
    memberRows: data.team,
    personNameById: names,
    skipDeclinedShadow: true,
  });
  assert.equal(live.record.members.length, 2, 'confirmed and unconfirmed only');
  assert.deepEqual(live.record.members.map((m) => m.name), ['Will Vaughan', 'Max Borden']);
  assert.deepEqual(Object.keys(live.record.members[0]), Object.keys(sync.record.members[0]));
  assert.deepEqual(Object.keys(live.record), Object.keys(sync.record));
  assert.equal(statusWord('C'), 'confirmed');
  assert.equal(statusWord('U'), 'unconfirmed');
  assert.equal(statusWord('D'), 'declined');
  assert.equal(isDeclinedStatus('Declined'), true);
  assert.equal(plansForMonthRecords([sync.record, { id: 'x', date: '2027-01-03' }], '2026-12').length, 1);

  // Both sync and month-plans use the one shared mapping module.
  const syncSrc = read('scripts/sync.mjs');
  assert.match(syncSrc, /from '\.\.\/supabase\/functions\/_shared\/plan-mapping\.js'/);
  assert.match(syncSrc, /buildPlanRecord\(/);
  assert.match(syncSrc, /plansForMonthRecords\(/);
  const fnSrc = read('supabase/functions/_shared/month-plans.js');
  assert.match(fnSrc, /from '\.\/plan-mapping\.js'/);
  assert.match(fnSrc, /buildPlanRecord\(/);
});

// ---------- 2. month-plans auth and result ----------

test('month-plans rejects a non-allowlisted user and makes no Planning Center call', async () => {
  resetPcoTokenCache();
  const { calls, fetchImpl } = mockServer({ allow: [] });
  const res = await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-01T12:00:00Z') });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'forbidden');
  assert.ok(!calls.some((c) => c.url.includes('pco.test')), 'no Planning Center calls');
  assert.ok(!calls.some((c) => c.url.includes('schedule_plans')), 'no write');
});

test('month-plans allows an active read-only viewer for their folder and returns the plans', async () => {
  resetPcoTokenCache();
  const { calls, fetchImpl } = mockServer({ allow: viewerAllow() });
  const now = Date.parse('2026-12-01T12:00:00Z');
  const res = await handleMonthPlans(request('st1', '2026-12'), { fetchImpl, env: ENV, now: () => now });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.synced_at, new Date(now).toISOString());
  assert.equal(body.plans.length, 1);
  const plan = body.plans[0];
  assert.equal(plan.date, '2026-12-06');
  assert.equal(plan.title, 'December 6');
  assert.deepEqual(plan.members.map((m) => m.name), ['Will Vaughan', 'Max Borden']);
  assert.deepEqual(plan.members.map((m) => m.status), ['confirmed', 'unconfirmed']);
  assert.ok(!body.plans.some((p) => p.members.some((m) => m.status === 'declined' || /shadow/i.test(m.position))));

  // Upsert into schedule_plans only, with the folder, month and synced_at.
  const ups = calls.filter((c) => c.url.includes('/rest/v1/schedule_plans?on_conflict=folder_id,month'));
  assert.equal(ups.length, 1);
  assert.equal(ups[0].method, 'POST');
  assert.match(ups[0].headers.Prefer, /resolution=merge-duplicates/);
  const row = JSON.parse(ups[0].body)[0];
  assert.deepEqual(Object.keys(row).sort(), ['folder_id', 'month', 'plans', 'synced_at']);
  assert.equal(row.folder_id, 'st1');
  assert.equal(row.month, '2026-12');
  assert.equal(row.synced_at, new Date(now).toISOString());
  assert.deepEqual(row.plans, body.plans);

  // No proposal is written, no workflow or GitHub call is made, and no secret is returned.
  assert.ok(!calls.some((c) => /\/rest\/v1\/schedules\b/.test(c.url)), 'schedules table is never touched');
  assert.ok(!calls.some((c) => /github\.com/.test(c.url)), 'no GitHub call');
  const text = JSON.stringify(body);
  for (const secret of ['pco-secret', 'service-key', 'anon-key', 'tok-1']) {
    assert.ok(!text.includes(secret), `response does not include ${secret}`);
  }
});

test('month-plans rejects a viewer for another folder and an inactive user', async () => {
  resetPcoTokenCache();
  const { fetchImpl } = mockServer({ allow: viewerAllow() });
  const res = await handleMonthPlans(request('other', '2026-12'), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-01T12:00:00Z') });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'forbidden');

  const inactive = mockServer({ allow: [{ ...viewerAllow()[0], active: false }] });
  const res2 = await handleMonthPlans(request('st1', '2026-12'), { fetchImpl: inactive.fetchImpl, env: ENV, now: () => Date.now() });
  assert.equal(res2.status, 403);
  assert.equal((await res2.json()).code, 'forbidden');

  // Admin can read any folder; missing sign-in is rejected.
  assert.equal(canViewFolder({ active: true, is_admin: true, folders: [] }, 'anything'), true);
  assert.equal(canViewFolder({ active: true, is_admin: false, folders: ['st1'] }, 'st1'), true);
  assert.equal(canViewFolder({ active: true, is_admin: false, folders: ['st1'] }, 'other'), false);
  assert.equal(canViewFolder({ active: false, is_admin: true }, 'st1'), false);
  const noAuth = await handleMonthPlans(
    new Request('https://proj.test/functions/v1/month-plans', { method: 'POST', body: '{}' }),
    { fetchImpl, env: ENV, now: () => Date.now() }
  );
  assert.equal(noAuth.status, 401);
});

test('month-plans caches the Planning Center token in function memory and uses Bearer auth', async () => {
  resetPcoTokenCache();
  const { calls, fetchImpl } = mockServer({ allow: viewerAllow() });
  const env = { ...ENV };
  const now = () => Date.parse('2026-12-01T12:00:00Z');
  await handleMonthPlans(request('st1', '2026-12'), { fetchImpl, env, now });
  await handleMonthPlans(request('st1', '2026-12'), { fetchImpl, env, now });
  const tokenCalls = calls.filter((c) => c.url === 'https://pco.test/oauth/token');
  assert.equal(tokenCalls.length, 1, 'the access token is fetched once and cached');
  assert.equal(tokenCalls[0].body, 'grant_type=client_credentials');
  assert.match(tokenCalls[0].headers.Authorization, /^Basic /);
  const pcoCalls = calls.filter((c) => c.url.startsWith('https://pco.test/services/v2/'));
  assert.ok(pcoCalls.length > 0);
  for (const c of pcoCalls) assert.equal(c.headers.Authorization, 'Bearer tok-1');
});

test('month-plans saves an empty plans array when Planning Center has no plans that month', async () => {
  resetPcoTokenCache();
  const { calls, fetchImpl } = mockServer({ allow: viewerAllow() });
  const now = Date.parse('2026-12-01T12:00:00Z');
  const res = await handleMonthPlans(request('st1', '2026-11'), { fetchImpl, env: ENV, now: () => now });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.plans, []);
  const ups = calls.filter((c) => c.url.includes('/rest/v1/schedule_plans'));
  assert.equal(ups.length, 1, 'empty month is still saved');
  assert.deepEqual(JSON.parse(ups[0].body)[0].plans, []);
});

test('month-plans returns a plain message and no secrets when Planning Center fails', async () => {
  resetPcoTokenCache();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.startsWith('https://proj.test/auth/v1/user')) return new Response(JSON.stringify({ email: 'leader@example.com' }));
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return new Response(JSON.stringify(viewerAllow()));
    if (u === 'https://pco.test/oauth/token') return new Response(JSON.stringify({ access_token: 'tok-1' }));
    return new Response('server error', { status: 500 });
  };
  const res = await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => Date.now() });
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.message, 'Could not load the latest plans from Planning Center.');
  assert.ok(!/pco|token|secret|supabase|sql/i.test(body.message), 'plain message only');
});

// ---------- 3. Page: fetch only when missing or stale ----------

test('page asks for plans only when the row is missing or older than 10 minutes', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  assert.equal(PLAN_STALE_MS, 10 * 60 * 1000);
  assert.equal(needsPlanRefresh(null, now), true, 'no schedule_plans row');
  assert.equal(needsPlanRefresh({ synced_at: new Date(now - 60 * 1000).toISOString() }, now), false, 'fresh row');
  assert.equal(needsPlanRefresh({ synced_at: new Date(now - 9 * 60 * 1000).toISOString() }, now), false, 'under 10 minutes');
  assert.equal(needsPlanRefresh({ synced_at: new Date(now - 11 * 60 * 1000).toISOString() }, now), true, 'stale row');
  assert.equal(needsPlanRefresh({ synced_at: new Date(now - PLAN_STALE_MS).toISOString() }, now), false, 'exactly 10 minutes is not older');
  assert.equal(needsPlanRefresh({ synced_at: 'not-a-date' }, now), true, 'bad synced_at');

  const app = read('js/app.js');
  assert.match(app, /if \(needsPlanRefresh\(planMonth, Date\.now\(\)\) && state\.planFetchKey !== planKey\)/);
  assert.match(app, /state\.planFetchKey = planKey;/);
  assert.match(app, /setTimeout\(\(\) => \{ fetchMonthPlans\(folder, month, planKey\); \}, 0\)/);
  assert.match(app, /esc\(LOADING_PLANS_MESSAGE\)/);
  // No fetch in keystroke handlers.
  const onInput = app.slice(app.indexOf('function onInput('));
  assert.ok(!/month-plans|fetchMonthPlans|callMonthPlans/.test(onInput), 'no plans fetch on input');
  // Folder and month changes call loadSchedule, which uses the guard.
  assert.match(app, /state\.month = v;[\s\S]*?await loadSchedule\(\);/);
});

test('page fetch result: fresh plans update the box, missing function is a silent fallback, failure shows a plain note', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const ok = planRefreshResult(
    { ok: true, plans: [{ id: 'p1' }], synced_at: '2026-12-01T12:00:00Z' },
    { folderId: 'st1', month: '2026-12', now }
  );
  assert.equal(ok.updated, true);
  assert.equal(ok.error, false);
  assert.equal(ok.planMonth.folder_id, 'st1');
  assert.equal(ok.planMonth.month, '2026-12');
  assert.deepEqual(ok.planMonth.plans, [{ id: 'p1' }]);
  assert.equal(ok.planMonth.synced_at, '2026-12-01T12:00:00Z');

  const missing = planRefreshResult({ ok: false, not_deployed: true }, { folderId: 'st1', month: '2026-12', now });
  assert.equal(missing.updated, false);
  assert.equal(missing.error, false);
  assert.equal(missing.silent, true);
  assert.equal(missing.planMonth, null);
  assert.equal(planRefreshResult(undefined, { folderId: 'st1', month: '2026-12', now }).silent, true);

  const failed = planRefreshResult({ ok: false, code: 'failed' }, { folderId: 'st1', month: '2026-12', now });
  assert.equal(failed.updated, false);
  assert.equal(failed.error, true);
  assert.equal(failed.silent, false);

  const app = read('js/app.js');
  assert.match(app, /res\.status === 404\) return \{ ok: false, not_deployed: true \}/);
  assert.match(app, /return \{ ok: false, not_deployed: true \};\n  \}\n  if \(res\.status === 404\)/, 'network error falls back silently');
  assert.match(app, /if \(result\.updated\)[\s\S]*?else if \(result\.error\)/);
  assert.match(app, /state\.planErrorKey = key;/);
  assert.equal(LOADING_PLANS_MESSAGE, 'Loading plans from Planning Center...');
  assert.equal(PLANS_FETCH_FAILED_MESSAGE, 'Could not load the latest plans from Planning Center.');
});

test('page live plan fetch never creates a proposal and keeps the Run button path', () => {
  const app = read('js/app.js');
  const load = app.slice(app.indexOf('async function loadSchedule()'), app.indexOf('function candidateNamesFor('));
  assert.ok(!/\.(insert|upsert|update|delete)\(/.test(load), 'loadSchedule still only reads and calls month-plans');
  assert.ok(!/startRun\(|callRunFunction\(/.test(load), 'no build on page load');
  const fetchPart = app.slice(app.indexOf('async function fetchMonthPlans('), app.indexOf('function hasProposalFor('));
  assert.ok(fetchPart.length > 100);
  assert.ok(/callMonthPlans\(/.test(fetchPart));
  assert.ok(!/callRunFunction\(|startRun\(/.test(fetchPart), 'month-plans fetch does not start a build');
  assert.ok(!/\.(insert|upsert|update|delete)\(/.test(fetchPart), 'no direct schedules write in the page');
  assert.ok(!/schedules/.test(fetchPart), 'live fetch only reads and shows plans');
  // The Run button still calls run-schedule to build a proposal.
  assert.match(app, /callRunFunction\(\{ action: 'run', folderId: state\.folder\.id, month: state\.month \}\)/);
  // The month-plans function only upserts schedule_plans, never schedules.
  const fn = read('supabase/functions/_shared/month-plans.js');
  assert.match(fn, /rest\/v1\/schedule_plans\?on_conflict=folder_id,month/);
  assert.ok(!/\/rest\/v1\/schedules\b/.test(fn), 'no schedules table write');
  assert.ok(!/actions\/workflows/.test(fn), 'never dispatches the workflow');
});

// ---------- 4. Empty month and fallback message ----------

test('empty month shows the no-plans message once the month is synced; missing function keeps the old hint', () => {
  const emptyBox = scheduleBoxState({ hasProposal: false, planCount: 0, synced: true });
  assert.equal(emptyBox.noPlans, true);
  assert.equal(emptyBox.refreshNote, '', 'a synced empty month does not show the refresh hint');
  assert.match(NO_PLANS_MESSAGE, /^No plans in Planning Center for this month yet/);
  const model = scheduleTableModel({ mode: 'pco', plans: [], month: '2026-12' });
  assert.equal(model.noPlans, true);
  assert.equal(model.columns.length, 0);

  // Function missing (404/network): saved row stays; with no row, the hint stays.
  const fallback = planRefreshResult({ ok: false, not_deployed: true }, { folderId: 'st1', month: '2026-12', now: Date.now() });
  assert.equal(fallback.planMonth, null);
  const unsyncedBox = scheduleBoxState({ hasProposal: false, planCount: 0, synced: false });
  assert.equal(unsyncedBox.noPlans, true);
  assert.equal(unsyncedBox.refreshNote, NOT_REFRESHED_NOTE);

  // After a live fetch returns an empty plan list, the box has a saved empty list.
  const liveEmpty = planRefreshResult({ ok: true, plans: [], synced_at: '2026-12-01T12:00:00Z' }, { folderId: 'st1', month: '2026-12' });
  assert.equal(liveEmpty.updated, true);
  assert.deepEqual(liveEmpty.planMonth.plans, []);
  const after = scheduleBoxState({ hasProposal: false, planCount: liveEmpty.planMonth.plans.length, synced: !!liveEmpty.planMonth });
  assert.equal(after.noPlans, true);
  assert.equal(after.refreshNote, '');
});

test('month-plans function file and page wiring exist for deploy and setup docs', () => {
  assert.ok(fs.existsSync(path.join(root, 'supabase/functions/month-plans/index.ts')));
  const idx = read('supabase/functions/month-plans/index.ts');
  assert.match(idx, /Deno\.serve/);
  assert.match(idx, /handleMonthPlans/);
  assert.match(idx, /PCO_CLIENT_ID/);
  assert.match(idx, /PCO_CLIENT_SECRET/);
  const app = read('js/app.js');
  assert.match(app, /functions\/v1\/month-plans/);
  const sql = read('sql/schema.sql');
  assert.match(sql, /schedule_plans[\s\S]*?synced_at timestamptz not null default now\(\)/);
  assert.match(sql, /primary key \(folder_id, month\)/);
  assert.match(sql, /grant [\s\S]*?on public\.schedule_plans to service_role|grant select, insert, update, delete on public\.schedule_plans/);
});
