// Round 9: fix the round 8 page crash (undefined planPrefetchSeen), keep the
// page usable when background plan refresh fails, avoid saving partial plans on
// Planning Center 429s, and make Run/build honor AV filtering for the folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleMonthPlans, resetPeopleCache } from '../supabase/functions/_shared/month-plans.js';
import { SupabaseClient } from '../js/supabase.js';
import {
  PLANS_FETCH_FAILED_MESSAGE,
  PLANS_BUSY_MESSAGE,
  planRefreshResult,
} from '../engine/schedule-view.js';
import { isAvPosition, AV_KEYWORDS } from '../engine/av.js';
import { buildProposal, buildContext } from '../engine/engine.js';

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
const viewerAllow = () => [{ email: 'leader@example.com', role: 'viewer', is_admin: false, folders: ['st1'], active: true }];
const jsonRes = (body, status = 200) =>
  new Response(body == null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const request = (folderId = 'st1', month = '2026-12') =>
  new Request('https://proj.test/functions/v1/month-plans', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId, month }),
  });

// ---------- 1. Page stays usable: no undefined state, refresh errors are hints ----------

test('app state: every state.<name> used in js/app.js is defined, and the round 8 crash is gone', () => {
  const app = read('js/app.js');
  assert.ok(!/state\.planPrefetchSeen/.test(app), 'no undefined planPrefetchSeen reference');
  assert.match(app, /state\.prefetchSeen\.add\(planKey\);/);
  const stateSrc = app.slice(app.indexOf('const state = {'), app.indexOf('\nlet toastTimer'));
  const defined = new Set([...stateSrc.matchAll(/^\s{2}([A-Za-z0-9_]+):/gm)].map((m) => m[1]));
  const used = new Set([...app.matchAll(/\bstate\.([A-Za-z0-9_]+)/g)].map((m) => m[1]));
  for (const key of used) {
    assert.ok(defined.has(key), `state.${key} is used but not defined in the state object`);
  }
  // loadSchedule and the plan fetch both catch their own errors so a refresh
  // problem stays an inline hint and never becomes the page-level error.
  const load = app.slice(app.indexOf('async function loadSchedule()'), app.indexOf('function candidateNamesFor('));
  assert.match(load, /catch \(err\) \{\n\s*\/\/ A real failure to load the visible month/);
  assert.match(load, /catch \(err\) \{\n\s*console\.error\('plan refresh could not start', err\);/);
  const fetchPart = app.slice(app.indexOf('async function fetchMonthPlans('), app.indexOf('// ---------- Background plan prefetch'));
  assert.match(fetchPart, /try \{\n\s*resp = await callMonthPlans/);
  assert.match(fetchPart, /catch \(err\) \{\n\s*console\.error\('month-plans call failed', err\);/);
  assert.ok(!/throw /.test(fetchPart), 'fetchMonthPlans never throws');
});

test('page error handling: a real load failure is clear and specific, a plan refresh failure is a small hint', () => {
  const app = read('js/app.js');
  assert.match(app, /if \(status === 401 \|\| status === 403\) text = 'Could not load this page\. Your sign-in is no longer valid\. Sign in again, then try again\.'/);
  assert.match(app, /else if \(status >= 500\) text = 'Could not load this page\. The service did not answer\. Try again in a minute\.'/);
  assert.match(app, /Failed while loading \$\{table\}/);
  assert.match(app, / \(code \$\{status\}\)\.`/);
  assert.equal(PLANS_FETCH_FAILED_MESSAGE, 'Could not load the latest plans from Planning Center.');
  assert.equal(PLANS_BUSY_MESSAGE, 'Planning Center is busy right now. Saved plans are still shown.');
  assert.match(app, /const msg = busy \? PLANS_BUSY_MESSAGE : PLANS_FETCH_FAILED_MESSAGE;/);

  const busy = planRefreshResult({ ok: false, code: 'rate_limited', detail: 'pco_429' }, { folderId: 'st1', month: '2026-12' });
  assert.equal(busy.updated, false);
  assert.equal(busy.error, true);
  assert.equal(busy.busy, true);
  assert.equal(busy.planMonth, null);
  const failed = planRefreshResult({ ok: false, code: 'failed', detail: 'pco_500' }, { folderId: 'st1', month: '2026-12' });
  assert.equal(failed.error, true);
  assert.equal(failed.busy, false);
  assert.equal(failed.detail, 'pco_500');
});

// ---------- 2. One token refresh at a time ----------

test('supabase client: concurrent session checks share one refresh and keep the new session', async () => {
  const realFetch = globalThis.fetch;
  let refreshCalls = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/auth/v1/token?grant_type=refresh_token')) {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 5));
      return jsonRes({ access_token: 'tok-new', refresh_token: 'ref-new', expires_in: 3600 });
    }
    if (u.includes('/rest/v1/schedules')) {
      assert.equal(init.headers.Authorization, 'Bearer tok-new');
      return jsonRes([]);
    }
    return jsonRes({}, 404);
  };
  try {
    const client = new SupabaseClient('https://proj.test', 'anon');
    client.session = { access_token: 'tok-old', refresh_token: 'ref-old', expires_at: Date.now() - 1000 };
    const [a, b] = await Promise.all([client.ensureSession(), client.ensureSession()]);
    assert.equal(refreshCalls, 1, 'only one refresh request is sent');
    assert.equal(a.access_token, 'tok-new');
    assert.equal(b.access_token, 'tok-new');
    assert.equal(client.session.access_token, 'tok-new');
    // A 401 then retries once with the refreshed token.
    const rows = await client.select('schedules', 'select=*');
    assert.deepEqual(rows, []);
    assert.equal(client.session.refresh_token, 'ref-new');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('supabase client: a failed refresh clears the session and does not crash', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonRes({ error: 'invalid_grant' }, 400);
  try {
    const client = new SupabaseClient('https://proj.test', 'anon');
    client.session = { access_token: 'tok-old', refresh_token: 'ref-bad', expires_at: Date.now() - 1000 };
    const [a, b] = await Promise.all([client.ensureSession(), client.ensureSession()]);
    assert.equal(a, null);
    assert.equal(b, null);
    assert.equal(client.session, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------- 3. month-plans: retry 429 and never save partial plans ----------

function pcoMock(options = {}) {
  const calls = [];
  let detail429Left = options.detail429Left || 0;
  let people429Left = options.people429Left || 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body || '' });
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'leader@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes(viewerAllow());
    if (u.startsWith('https://proj.test/rest/v1/schedule_plans')) return jsonRes(null, 201);
    if (u.startsWith('https://pco.test/services/v2/people')) {
      if (people429Left > 0) {
        people429Left -= 1;
        return jsonRes({ error: 'rate limited' }, 429);
      }
      return jsonRes({ data: [{ id: 'p1', attributes: { full_name: 'Will Vaughan' } }] });
    }
    if (u.includes('/service_types/st1/plans?')) {
      return jsonRes({
        data: [
          { id: 'pl1', attributes: { sort_date: '2026-12-06T14:00:00Z', title: 'December 6' } },
          { id: 'pl2', attributes: { sort_date: '2026-12-13T14:00:00Z', title: 'December 13' } },
        ],
      });
    }
    if (/\/plans\/pl\d+\/(plan_times|team_members)/.test(u)) {
      if (detail429Left > 0) {
        detail429Left -= 1;
        return jsonRes({ error: 'rate limited' }, 429);
      }
      if (u.includes('plan_times')) {
        return jsonRes({ data: [{ id: 't1', attributes: { starts_at: '2026-12-06T14:00:00Z', time_type: 'service' } }] });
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
    return jsonRes({ error: 'not found' }, 404);
  };
  return { fetchImpl, calls };
}

test('month-plans retries a Planning Center 429 and saves the full plans once it succeeds', async () => {
  resetPeopleCache();
  const { fetchImpl, calls } = pcoMock({ detail429Left: 2, people429Left: 1 });
  const res = await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-01T12:00:00Z'), retryBaseMs: 1 });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.plans.length, 2);
  for (const p of body.plans) {
    assert.equal(p.times.length, 1, 'times are saved');
    assert.equal(p.members.length, 1, 'members are saved');
    assert.equal(p.members[0].name, 'Will Vaughan');
  }
  const ups = calls.filter((c) => c.url.includes('/rest/v1/schedule_plans') && c.method === 'POST');
  assert.equal(ups.length, 1);
  assert.equal(JSON.parse(ups[0].body)[0].plans.length, 2);
  assert.ok(calls.filter((c) => c.url.startsWith('https://pco.test/services/v2/')).length > 4, 'retries made more calls');
});

test('month-plans returns rate_limited with no save when 429 keeps failing, and never overwrites saved plans with empty members', async () => {
  resetPeopleCache();
  const { fetchImpl, calls } = pcoMock({ detail429Left: 99 });
  const res = await handleMonthPlans(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-01T12:00:00Z'), retryBaseMs: 1 });
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'rate_limited');
  assert.equal(body.detail, 'pco_429');
  assert.equal(body.message, 'Could not load the latest plans from Planning Center.');
  assert.ok(!/secret|token|sql|supabase/i.test(body.message + body.detail), 'plain message and safe detail only');
  const ups = calls.filter((c) => c.url.includes('/rest/v1/schedule_plans') && c.method === 'POST');
  assert.equal(ups.length, 0, 'no partial plan list is saved');
  // A plan time or team member failure is not swallowed as an empty list.
  const fn = read('supabase/functions/_shared/month-plans.js');
  assert.ok(!/teamMembers\(folderId, plan\.id\)\.catch\(\(\) => \[\]\)/.test(fn));
  assert.match(fn, /throw lastError \|\| new Error\('PCO request failed'\);/);
  assert.match(fn, /PCO_ATTEMPTS = 3/);
  assert.match(fn, /if \(status === 429\) return fail\('rate_limited', FAILED, 200, 'pco_429'\);/);
  const standalone = read('supabase/functions/month-plans/standalone.ts');
  assert.match(standalone, /PCO_ATTEMPTS = 3/);
  assert.match(standalone, /return fail\('rate_limited', FAILED, 200, 'pco_429'\);/);
});

// ---------- 4. AV roles are filtered in the engine/build, not only on the page ----------

test('AV matching treats Slides and projected media as AV, and shadow positions are never proposed', () => {
  assert.ok(AV_KEYWORDS.includes('Slide'));
  for (const name of ['Slides', 'Slide', 'Slides (Shadow)', 'Slides Team', 'Projection', 'Projection Operator', 'Lyrics Operator', 'Director', 'Resource Download']) {
    assert.equal(isAvPosition(name), true, `${name} is AV`);
  }
  for (const name of ['Worship Leader', 'Vocals', 'Keys', 'Drums', 'Host']) {
    assert.equal(isAvPosition(name), false, `${name} is not AV`);
  }

  const rules = {
    schemaVersion: 2,
    positions: ['Worship Leader', 'Vocals', 'Audio', 'Audio (Shadow)', 'Lights', 'Slides', 'Slides (Shadow)', 'Director', 'Resource Download'],
    requiredPositions: ['Worship Leader', 'Vocals', 'Audio', 'Slides'],
    slotsPerPosition: { Vocals: 2 },
    defaults: { frequency: 'once_a_month', noBackToBack: true },
    people: { 'Will Vaughan': { frequency: 'every_week', priority: true, exemptRest: true } },
    pairs: [],
    positionRules: [],
    replacements: [],
    preferences: [],
  };
  const input = (ignoreAv) => ({
    month: '2026-02',
    folder: { id: 'greer', name: 'Greer 9am & 11am Service', ignore_av: ignoreAv },
    ignoreAv,
    plans: [
      {
        id: 'p1',
        date: '2026-02-01',
        title: 'February',
        times: [{ startsAt: '2026-02-01T14:00:00Z', endsAt: '2026-02-01T15:00:00Z' }],
        members: [
          { name: 'Will Vaughan', position: 'Worship Leader', status: 'confirmed' },
          { name: 'Alex Audio', position: 'Audio', status: 'confirmed' },
          { name: 'Sam Lights', position: 'Lights', status: 'confirmed' },
          { name: 'Susan Slides', position: 'Slides', status: 'confirmed' },
        ],
      },
    ],
    roster: [
      { name: 'Will Vaughan', personId: 'w', positions: ['Worship Leader'] },
      { name: 'Alex Audio', personId: 'a', positions: ['Audio'] },
      { name: 'Sam Lights', personId: 's', positions: ['Lights'] },
      { name: 'Susan Slides', personId: 'sl', positions: ['Slides'] },
    ],
    peopleData: {},
    rules,
  });

  const on = buildContext(input(true));
  assert.deepEqual(on.positions, ['Worship Leader', 'Vocals'], 'AV and shadow rows are left out when AV is ignored');
  assert.deepEqual(on.requiredPositions, ['Worship Leader', 'Vocals'], 'required AV positions are left out too');
  const proposalOn = buildProposal(input(true));
  for (const slots of Object.values(proposalOn.schedule)) {
    for (const av of ['Audio', 'Lights', 'Slides', 'Audio (Shadow)', 'Slides (Shadow)', 'Director', 'Resource Download']) {
      assert.ok(!(av in slots), `${av} row is not in the proposal when AV is ignored`);
    }
  }
  assert.ok(!proposalOn.positions.some((p) => /shadow/i.test(p)), 'no shadow row ever appears');

  const off = buildContext(input(false));
  assert.ok(off.positions.includes('Audio'));
  assert.ok(off.positions.includes('Lights'));
  assert.ok(off.positions.includes('Slides'));
  assert.ok(off.positions.includes('Director'), 'other folders can still include Director');
  assert.ok(off.positions.includes('Resource Download'), 'other folders can still include Resource Download');
  assert.ok(!off.positions.includes('Slides (Shadow)'), 'shadow positions are always left out');
  assert.ok(!off.positions.includes('Audio (Shadow)'));
  assert.ok(!(off.existing.p1 || []).some((m) => /shadow/i.test(m.position)));
});

// ---------- 5. Run carries AV state; function, workflow and sync honor it ----------

test('page Run sends the current AV state and keeps the stored Run call', () => {
  const app = read('js/app.js');
  assert.match(app, /callRunFunction\(\{ action: 'run', folderId: state\.folder\.id, month: state\.month \}\)/);
  const runFn = app.slice(app.indexOf('async function callRunFunction('), app.indexOf('async function startRun('));
  assert.match(runFn, /if \(payload && payload\.action === 'run'\)/);
  assert.match(runFn, /const showAv = !!\(state\.folder && state\.showAv\);/);
  assert.match(runFn, /const ignoreAv = !!\(state\.folder && \(state\.folder\.ignore_av \|\| !state\.showAv\)\);/);
  assert.match(runFn, /payload = \{ \.\.\.payload, ignoreAv, showAv \};/);
});

test('run-schedule reads ignore_av safely, combines it with the page state, and passes it to the workflow', () => {
  const fn = read('supabase/functions/run-schedule/index.ts');
  assert.match(fn, /select=id,enabled,ignore_av&order=name\.asc/);
  assert.match(fn, /else ignoreAvColumn = false;/);
  assert.match(fn, /if \(!ignoreAvColumn\) \{[\s\S]*?select=id,enabled&order=name\.asc/);
  assert.match(fn, /const folderIgnoresAv = !!\(ignoreAvColumn && folderRow && folderRow\.ignore_av === true\);/);
  assert.match(fn, /const ignoreAv = folderIgnoresAv \|\| body\.ignoreAv === true \|\| body\.showAv === false;/);
  assert.match(fn, /const ignoreAvInput = ignoreAv \? 'true' : 'false';/);
  assert.match(fn, /inputs: \{ month, folder: folderId, build: 'true', ignore_av: ignoreAvInput \}/);
  assert.match(fn, /console\.error\('run-schedule: dispatch failed', dispatch\.status\);/);
  assert.match(fn, /return fail\(FAILED, 'failed', 200, `dispatch_\$\{dispatch\.status\}`\);/);

  const yml = read('.github/workflows/schedule.yml');
  assert.match(yml, /^\s{6}ignore_av:\s*$/m);
  const avInput = yml.slice(yml.indexOf('      ignore_av:'));
  assert.match(avInput, /required:\s*false/);
  assert.match(avInput, /default:\s*""/);
  assert.match(yml, /IGNORE_AV:\s*\$\{\{\s*inputs\.ignore_av\s*\}\}/, 'sync receives the AV input');
});

test('sync honors the Run AV input, falls back to the folder value, and survives a missing ignore_av column', () => {
  const sync = read('scripts/sync.mjs');
  assert.match(sync, /const ignoreAvInput = \(argValue\('--ignore-av'\) \|\| process\.env\.IGNORE_AV \|\| ''\)\.trim\(\)\.toLowerCase\(\);/);
  assert.match(sync, /ignoreAvInput === 'true' \|\| ignoreAvInput === '1'/);
  assert.match(sync, /ignoreAvInput === 'false' \|\| ignoreAvInput === '0'/);
  assert.match(sync, /const ignoreAv = ignoreAvFlag === null \? folderIgnoresAv : ignoreAvFlag;/);
  assert.match(sync, /console\.log\(`AV positions: \$\{ignoreAv \? 'ignored' : 'included'\}/);
  // Missing column: skip ignore_av in new rows and use the run input.
  assert.match(sync, /await db\.get\('service_types\?select=ignore_av&limit=1'\)/);
  assert.match(sync, /\.\.\.\(ignoreAvColumn \? \{ ignore_av: avIgnoreSeed\(t\.name\) \} : \{\}\),/);
  assert.match(sync, /service_types\.ignore_av column is missing/);
  // Build receives the effective value for this folder.
  assert.match(sync, /folder: \{ id: serviceTypeId, name: folder\.name, ignore_av: ignoreAv \},/);
  assert.match(sync, /\bignoreAv,\n\s*plans: planRecords,/);
});
