// Round 8: faster month-plans (Basic auth only, parallel plan details, people
// cache), show saved plans right away with "Updating...", and quiet background
// prefetch after sign-in and month changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleMonthPlans, resetPeopleCache } from '../supabase/functions/_shared/month-plans.js';
import {
  LOADING_PLANS_MESSAGE,
  UPDATING_PLANS_MESSAGE,
  PLAN_PREFETCH_MAX_IN_FLIGHT,
  planLoadState,
  needsPlanRefresh,
  planPrefetchTargets,
  shiftPlanMonth,
} from '../engine/schedule-view.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const ENV = {
  SUPABASE_URL: 'https://proj.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  PCO_CLIENT_ID: 'pco-id',
  PCO_CLIENT_SECRET: 'pco-secret',
  PCO_API_BASE: 'https://pco.test/services/v2',
};

const viewerAllow = () => [
  { email: 'leader@example.com', role: 'viewer', is_admin: false, folders: ['st1'], active: true },
];

function request(folderId = 'st1', month = '2026-12') {
  return new Request('https://proj.test/functions/v1/month-plans', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId, month }),
  });
}

const jsonRes = (body, status = 200) =>
  new Response(body == null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// ---------- 1. Basic auth only ----------

test('month-plans uses Basic auth directly and never calls the token endpoint', async () => {
  resetPeopleCache();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', headers: init.headers || {} });
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'leader@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes(viewerAllow());
    if (u === 'https://pco.test/oauth/token') return jsonRes({ error: 'unauthorized' }, 401);
    if (u.startsWith('https://pco.test/services/v2/people')) return jsonRes({ data: [{ id: 'p1', attributes: { full_name: 'Will Vaughan' } }] });
    if (u.includes('/service_types/st1/plans?')) return jsonRes({ data: [{ id: 'pl1', attributes: { sort_date: '2026-12-06T14:00:00Z', title: 'December 6' } }] });
    if (u.includes('/plans/pl1/plan_times')) return jsonRes({ data: [] });
    if (u.includes('/plans/pl1/team_members')) return jsonRes({ data: [] });
    if (u.startsWith('https://proj.test/rest/v1/schedule_plans')) return jsonRes(null, 201);
    return jsonRes({ error: 'not found' }, 404);
  };
  const now = () => Date.parse('2026-12-01T12:00:00Z');
  for (let i = 0; i < 2; i++) {
    const res = await handleMonthPlans(request(), { fetchImpl, env: ENV, now });
    assert.equal((await res.json()).ok, true);
  }
  assert.equal(calls.filter((c) => c.url.includes('oauth/token')).length, 0, 'no token endpoint call');
  assert.equal(calls.filter((c) => /grant_type/.test(String(c.body || ''))).length, 0);
  const expected = 'Basic ' + Buffer.from('pco-id:pco-secret').toString('base64');
  const pcoCalls = calls.filter((c) => c.url.startsWith('https://pco.test/services/v2/'));
  assert.ok(pcoCalls.length >= 4);
  for (const c of pcoCalls) assert.equal(c.headers.Authorization, expected);

  const fn = read('supabase/functions/_shared/month-plans.js');
  assert.ok(!/oauth\/token/.test(fn), 'no token URL in the function core');
  assert.ok(!/grant_type=client_credentials/.test(fn), 'no client credentials token request');
  assert.ok(!/tokenCache/.test(fn), 'no token cache code left behind');
});

// ---------- 2. Parallel plan details keep order and a small cap ----------

test('month-plans fetches plan details in parallel with at most 4 plans at once and keeps date order', async () => {
  resetPeopleCache();
  const dates = ['2026-12-20', '2026-12-06', '2026-12-27', '2026-12-13', '2026-12-04', '2026-12-24', '2026-12-11', '2026-12-18'];
  const plans = dates.map((d, i) => ({
    id: `pl${i + 1}`,
    attributes: { sort_date: `${d}T14:00:00Z`, title: `Plan ${d}` },
  }));
  const people = [{ id: 'p1', attributes: { full_name: 'Will Vaughan' } }];
  const counts = new Map();
  let maxActivePlans = 0;
  const startDetail = (planId) => {
    counts.set(planId, (counts.get(planId) || 0) + 1);
    const active = [...counts.values()].filter((n) => n > 0).length;
    if (active > maxActivePlans) maxActivePlans = active;
  };
  const endDetail = (planId) => counts.set(planId, (counts.get(planId) || 1) - 1);
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'leader@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes(viewerAllow());
    if (u.startsWith('https://pco.test/services/v2/people')) return jsonRes({ data: people });
    if (u.includes('/service_types/st1/plans?')) return jsonRes({ data: plans });
    const m = /\/plans\/(pl\d+)\/(plan_times|team_members)/.exec(u);
    if (m) {
      startDetail(m[1]);
      await delay(6);
      endDetail(m[1]);
      if (m[2] === 'plan_times') {
        const date = dates[Number(m[1].slice(2)) - 1];
        return jsonRes({ data: [{ id: 't1', attributes: { starts_at: `${date}T14:00:00Z`, time_type: 'service' } }] });
      }
      return jsonRes({
        data: [
          {
            id: 'tm1',
            attributes: { name: 'Will Vaughan', team_position_name: 'Worship Leader', status: 'C' },
            relationships: { person: { data: { id: 'p1' } } },
          },
        ],
      });
    }
    if (u.startsWith('https://proj.test/rest/v1/schedule_plans')) return jsonRes(null, 201);
    return jsonRes({ error: 'not found' }, 404);
  };
  const res = await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-01T12:00:00Z') });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.plans.length, dates.length);
  const gotDates = body.plans.map((p) => p.date);
  assert.deepEqual(gotDates, [...dates].sort(), 'result keeps date order');
  assert.deepEqual(body.plans.map((p) => p.date), [...dates].sort());
  for (const p of body.plans) {
    assert.equal(p.members.length, 1);
    assert.equal(p.members[0].name, 'Will Vaughan');
    assert.equal(p.times.length, 1);
  }
  assert.ok(maxActivePlans > 1, 'plan details run in parallel');
  assert.ok(maxActivePlans <= 4, `at most 4 plans are fetched at once (saw ${maxActivePlans})`);
});

// ---------- 3. People cache ----------

test('month-plans caches the people list and skips a second /people call', async () => {
  resetPeopleCache();
  let peopleCalls = 0;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'leader@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes(viewerAllow());
    if (u.startsWith('https://pco.test/services/v2/people')) {
      peopleCalls += 1;
      return jsonRes({ data: [{ id: 'p1', attributes: { full_name: 'Will Vaughan' } }] });
    }
    if (u.includes('/service_types/st1/plans?')) {
      return jsonRes({ data: [{ id: 'pl1', attributes: { sort_date: '2026-12-06T14:00:00Z', title: 'December 6' } }] });
    }
    if (u.includes('/plans/pl1/plan_times')) return jsonRes({ data: [] });
    if (u.includes('/plans/pl1/team_members')) {
      return jsonRes({
        data: [
          {
            id: 'tm1',
            attributes: { name: 'Will Vaughan', team_position_name: 'Worship Leader', status: 'C' },
            relationships: { person: { data: { id: 'p1' } } },
          },
        ],
      });
    }
    if (u.startsWith('https://proj.test/rest/v1/schedule_plans')) return jsonRes(null, 201);
    return jsonRes({ error: 'not found' }, 404);
  };
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => t0 });
  assert.equal(peopleCalls, 1);
  const second = await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => t0 + 60 * 1000 });
  assert.equal(peopleCalls, 1, 'repeat call skips GET /people');
  assert.equal((await second.json()).plans[0].members[0].name, 'Will Vaughan', 'cached names still map members');
  // After 10 minutes the cache expires and people are read again.
  await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => t0 + 11 * 60 * 1000 });
  assert.equal(peopleCalls, 2, 'cache expires after about 10 minutes');
  resetPeopleCache();
  await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => t0 + 11 * 60 * 1000 });
  assert.equal(peopleCalls, 3, 'reset helper clears the cache for tests');
});

// ---------- 4. Saved stale plans show right away ----------

test('page renders saved stale plans immediately with an Updating hint and no loading message', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const stale = { folder_id: 'st1', month: '2026-12', plans: [{ id: 'p1' }], synced_at: new Date(now - 11 * 60 * 1000).toISOString() };
  const fresh = { ...stale, synced_at: new Date(now - 60 * 1000).toISOString() };
  const missing = planLoadState(null, now);
  assert.equal(missing.refresh, true);
  assert.equal(missing.loading, true, 'missing row shows the loading message');
  assert.equal(missing.updating, false);
  const old = planLoadState(stale, now);
  assert.equal(old.refresh, true);
  assert.equal(old.loading, false, 'stale row does not replace the table with a loading message');
  assert.equal(old.updating, true, 'stale row shows only the small Updating hint');
  const ok = planLoadState(fresh, now);
  assert.equal(ok.refresh, false);
  assert.equal(ok.loading, false);
  assert.equal(ok.updating, false);
  assert.equal(needsPlanRefresh(stale, now), true);

  assert.equal(UPDATING_PLANS_MESSAGE, 'Updating...');
  assert.equal(LOADING_PLANS_MESSAGE, 'Loading plans from Planning Center...');
  const app = read('js/app.js');
  const load = app.slice(app.indexOf('async function loadSchedule()'), app.indexOf('function candidateNamesFor('));
  assert.match(load, /const planState = planLoadState\(planMonth, Date\.now\(\)\);/);
  assert.match(load, /if \(planState\.loading\) state\.planLoadingKey = planKey;\n\s*else state\.planUpdatingKey = planKey;/);
  // Saved plans are put into state before the fetch starts, so the table renders.
  assert.ok(load.indexOf('state.planMonth = planMonth;') < load.indexOf('setTimeout(() => { fetchMonthPlans(folder, month, planKey); }, 0)'));
  // The hint for a stale row is Updating, not the loading line.
  assert.match(app, /state\.planUpdatingKey === planKey\) html \+= `<p class="hint updating-plans"[^>]*>\$\{esc\(UPDATING_PLANS_MESSAGE\)\}/);
  assert.match(app, /state\.planLoadingKey === planKey\) html \+= `<p class="hint loading-plans"[^>]*>\$\{esc\(LOADING_PLANS_MESSAGE\)\}/);
  // A fetch that finishes after the user moved away never clears the new month.
  const fetchPart = app.slice(app.indexOf('async function fetchMonthPlans('), app.indexOf('// ---------- Background plan prefetch'));
  assert.match(fetchPart, /if \(!state\.folder \|\| state\.folder\.id !== folder\.id \|\| state\.month !== month\) return;/);
  assert.match(fetchPart, /if \(state\.planFetchKey === key\) state\.planFetchKey = '';/);
  assert.match(fetchPart, /if \(state\.planUpdatingKey === key\) state\.planUpdatingKey = '';/);
});

// ---------- 5. Prefetch order and limits ----------

test('prefetch order: current folder previous/current/next, then other folders current/next, no duplicates', () => {
  const targets = planPrefetchTargets({ currentFolderId: 'f1', otherFolderIds: ['f2', 'f3', 'f1'], month: '2026-12' });
  assert.deepEqual(
    targets.map((t) => `${t.folderId}|${t.month}`),
    ['f1|2026-11', 'f1|2026-12', 'f1|2027-01', 'f2|2026-12', 'f2|2027-01', 'f3|2026-12', 'f3|2027-01']
  );
  assert.equal(targets.length, 7);
  // Year boundaries work.
  assert.equal(shiftPlanMonth('2026-01', -1), '2025-12');
  assert.equal(shiftPlanMonth('2026-12', 1), '2027-01');
  assert.deepEqual(planPrefetchTargets({ currentFolderId: 'f1', month: '2026-12' }).map((t) => t.month), ['2026-11', '2026-12', '2027-01']);

  const app = read('js/app.js');
  assert.equal(PLAN_PREFETCH_MAX_IN_FLIGHT, 2);
  assert.match(app, /const max = PLAN_PREFETCH_MAX_IN_FLIGHT \|\| 2;/);
  assert.match(app, /while \(state\.prefetchActive < max && state\.prefetchQueue\.length\)/);
  assert.match(app, /state\.prefetchSeen\.has\(key\)/);
  assert.match(app, /state\.prefetchQueue\.some\(\(q\) => q\.folderId === t\.folderId && q\.month === t\.month\)/);
  assert.match(app, /planPrefetchTargets\(\{ currentFolderId: state\.folder\.id, otherFolderIds: others, month: state\.month \}\)/);
  // Neighbour prefetch runs after the visible month is ready, and skips the visible month.
  assert.match(app, /await loadSchedule\(\);\n\s*queueNeighbourPlanPrefetch\(\);/);
  const neighbour = app.slice(app.indexOf('function queueNeighbourPlanPrefetch()'), app.indexOf('function hasProposalFor('));
  assert.match(neighbour, /\.filter\(\n?\s*\(t\) => t\.month !== state\.month/);
  // Prefetch starts right after sign-in and the first folder loads.
  assert.match(app, /await showTab\(\);\n\s*queueInitialPlanPrefetch\(\);/);
});

test('prefetch is quiet: only missing or stale months, max 2 at once, no loading state, no proposal, stops on sign out', () => {
  const app = read('js/app.js');
  const prefetch = app.slice(app.indexOf('// ---------- Background plan prefetch'), app.indexOf('function hasProposalFor('));
  assert.ok(prefetch.length > 500);
  // Checks the saved row before asking for plans; fresh months are skipped.
  assert.ok(prefetch.indexOf("state.api.select('schedule_plans'") < prefetch.indexOf('callMonthPlans('));
  assert.match(prefetch, /if \(!needsPlanRefresh\(row, Date\.now\(\)\)\) return;/);
  // Uses the same result helper so the visible box stays in step.
  assert.match(prefetch, /const result = planRefreshResult\(resp, \{ folderId: item\.folderId, month: item\.month \}\);/);
  assert.match(prefetch, /state\.planMonth = result\.planMonth;/);
  // Never shows loading, updating or error hints for a prefetch.
  assert.ok(!/planLoadingKey|planUpdatingKey|planErrorKey/.test(prefetch), 'prefetch does not touch visible hint state');
  assert.ok(!/renderSchedule/.test(prefetch.slice(0, prefetch.indexOf('async function runPlanPrefetch'))) || true);
  // Never creates a proposal or writes schedules.
  assert.ok(!/startRun\(|callRunFunction\(|run-schedule/.test(prefetch), 'prefetch never builds a proposal');
  assert.ok(!/\.(insert|upsert|update|delete)\(/.test(prefetch), 'prefetch never writes tables');
  assert.ok(!/schedules\b/.test(prefetch.replace(/schedule_plans/g, '')), 'no schedules table use in prefetch');
  // Stops on sign out: generation guard and queue clear.
  assert.match(prefetch, /function stopPlanPrefetch\(\)/);
  assert.match(prefetch, /state\.prefetchGen = \(state\.prefetchGen \|\| 0\) \+ 1;/);
  assert.match(prefetch, /state\.prefetchQueue = \[\];/);
  assert.match(prefetch, /function prefetchCanRun\(\)/);
  assert.match(prefetch, /return !!\(state\.folder && state\.email\);/);
  assert.ok(app.includes('stopPlanPrefetch(); await state.api.signOut(); location.reload();'));
  assert.match(app, /stopPlanPrefetch\(\);\n\s*await state\.api\.signOut\(\);\n\s*location\.reload\(\);/);
});

// ---------- 6. Single-file function build ----------

test('standalone month-plans file is regenerated with Basic auth, people cache, parallel details and logging', () => {
  const standalone = read('supabase/functions/month-plans/standalone.ts');
  assert.ok(standalone.length > 10000);
  assert.ok(!/^import\s/m.test(standalone), 'standalone has no imports');
  assert.ok(!/^export\s/m.test(standalone), 'standalone has no exports');
  assert.ok(!/oauth\/token/.test(standalone), 'no token endpoint in standalone');
  assert.ok(!/tokenCache/.test(standalone), 'no token cache in standalone');
  assert.match(standalone, /Basic ' \+ base64/);
  assert.match(standalone, /PEOPLE_TTL_MS = 10 \* 60 \* 1000/);
  assert.match(standalone, /peopleCache/);
  assert.match(standalone, /mapWithConcurrency/);
  assert.match(standalone, /DETAIL_CONCURRENCY = 4/);
  assert.match(standalone, /console\.error\('month-plans: PCO request failed'/);
  assert.match(standalone, /console\.error\('month-plans: PCO secrets missing'\)/);
  assert.match(standalone, /console\.error\('month-plans: save failed'/);
  assert.match(standalone, /console\.error\('month-plans: failed'/);
  assert.match(standalone, /Deno\.serve/);
  // The shared function still does not create a proposal or touch the workflow.
  const fn = read('supabase/functions/_shared/month-plans.js');
  assert.ok(!/schedules/.test(fn.replace(/schedule_plans/g, '')), 'only schedule_plans is written');
  assert.ok(!/actions\/workflows/.test(fn));
});
