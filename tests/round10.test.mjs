// Round 10: delete a saved proposal, and Push to PCO (the only Planning Center
// write): add people to plan positions with prepared notifications, skip people
// already there, report failures by name and reason, guard rails (editor + home
// campus), mark the proposal as pushed, and never send request emails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  handlePushPco,
  pushGuard as serverPushGuard,
  campusLabel,
  proposalAssignments as serverAssignments,
} from '../supabase/functions/_shared/push-pco.js';
import {
  PUSH_NOT_SETUP_MESSAGE,
  PUSH_FAILED_MESSAGE,
  PUSH_FORBIDDEN_MESSAGE,
  PUSH_WRONG_CAMPUS_MESSAGE,
  PUSH_NO_PROPOSAL_MESSAGE,
  PUSH_EMPTY_MESSAGE,
  PUSH_WRITE_REFUSED_MESSAGE,
  folderCampusLabel,
  pushGuard,
  proposalAssignments,
  pushCounts,
  pushConfirmMessage,
  pushSummaryMessage,
  pushStateView,
} from '../engine/schedule-view.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const GREER = '1620967';
const SPARTANBURG = '1657167';

const ENV = {
  SUPABASE_URL: 'https://proj.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  PCO_CLIENT_ID: 'pco-id',
  PCO_CLIENT_SECRET: 'pco-secret',
  PCO_API_BASE: 'https://pco.test/services/v2',
};

const FOLDERS = [
  {
    id: GREER,
    name: 'Greer 9am & 11am Service',
    enabled: true,
    campus: '',
    pco_campus: 'Greer',
    folder_path: 'Greer / Adult Worship',
    roster: [
      { name: 'Will Vaughan', personId: 'p1', positions: ['Worship Leader'] },
      { name: 'Hannah Williams', personId: 'p2', positions: ['Vocals'] },
      { name: 'Chris Davis', personId: 'p3', positions: ['Drums', 'Vocals'] },
    ],
  },
  {
    id: SPARTANBURG,
    name: 'Sunday Services | 8:45am and 10:30am',
    enabled: true,
    campus: '',
    pco_campus: '',
    folder_path: 'Spartanburg / SP Sunday Services',
    roster: [],
  },
];

const allowAdmin = () => ({
  email: 'wvaughan@example.com',
  role: 'editor',
  is_admin: true,
  active: true,
  folders: [GREER],
  home_folder: GREER,
});

const jsonRes = (body, status = 200) =>
  new Response(body == null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const teamPositions = () => [
  { id: 'tp1', attributes: { name: 'Worship Leader' }, relationships: { team: { data: { id: 't1' } } } },
  { id: 'tp2', attributes: { name: 'Vocals' }, relationships: { team: { data: { id: 't2' } } } },
  { id: 'tp3', attributes: { name: 'Drums' }, relationships: { team: { data: { id: 't3' } } } },
];

const people = () => [
  { id: 'p1', attributes: { full_name: 'Will Vaughan' } },
  { id: 'p2', attributes: { full_name: 'Hannah Williams' } },
  { id: 'p3', attributes: { full_name: 'Chris Davis' } },
];

const proposalRow = (overrides = {}) => ({
  folder_id: GREER,
  month: '2026-12',
  manual_edits: null,
  pushed_at: null,
  push_summary: null,
  data: {
    rows: [
      { key: 'pl1', planId: 'pl1', date: '2026-12-06', title: 'December 6' },
      { key: 'pl2', planId: 'pl2', date: '2026-12-13', title: 'December 13' },
    ],
    schedule: {
      pl1: {
        'Worship Leader': ['Will Vaughan'],
        Vocals: ['Hannah Williams', 'Chris Davis'],
      },
      pl2: {
        'Worship Leader': ['Will Vaughan'],
        Vocals: ['Hannah Williams'],
      },
    },
  },
  ...overrides,
});

const request = (folderId = GREER, month = '2026-12') =>
  new Request('https://proj.test/functions/v1/push-pco', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId, month }),
  });

function setup(options = {}) {
  const calls = [];
  const row = options.row !== undefined ? options.row : proposalRow();
  const existing = options.existing || {
    pl1: [
      { id: 'tm1', attributes: { team_position_name: 'Worship Leader', status: 'C' }, relationships: { person: { data: { id: 'p1' } }, team: { data: { id: 't1' } } } },
      { id: 'tm2', attributes: { team_position_name: 'Vocals', status: 'U' }, relationships: { person: { data: { id: 'p2' } }, team: { data: { id: 't2' } } } },
    ],
    pl2: [],
  };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ url: u, method, body: init.body || '', headers: init.headers || {} });
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'wvaughan@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes([options.allow || allowAdmin()]);
    if (u.startsWith('https://proj.test/rest/v1/service_types')) return jsonRes(options.folders || FOLDERS);
    if (u.startsWith('https://proj.test/rest/v1/schedules')) {
      if (method === 'GET') return jsonRes(row ? [row] : []);
      if (method === 'PATCH') return new Response(null, { status: 204 });
    }
    if (u.startsWith('https://pco.test/services/v2/service_types/1620967/team_positions')) return jsonRes({ data: teamPositions() });
    if (u.startsWith('https://pco.test/services/v2/people')) return jsonRes({ data: people() });
    const tm = /\/service_types\/1620967\/plans\/(pl\d+)\/team_members(\?|$)/.exec(u);
    if (tm) {
      const planId = tm[1];
      if (method === 'GET') return jsonRes({ data: existing[planId] || [] });
      if (method === 'POST') {
        const attrs = JSON.parse(init.body).data.attributes;
        if (options.onPost) {
          const custom = options.onPost(attrs, planId);
          if (custom) return custom;
        }
        return jsonRes({ data: { id: `tm-new-${calls.length}` } }, 201);
      }
    }
    return jsonRes({ error: 'not found' }, 404);
  };
  return { fetchImpl, calls };
}

// ---------- 1. Page helpers: confirm, counts, summary, guard ----------

test('push confirm message matches the requested wording and counts people and plans', () => {
  assert.equal(
    pushConfirmMessage({ people: 24, plans: 3, campus: 'Greer' }),
    'Push 24 people to 3 Greer plans? Requests will still need to go out from Planning Center.'
  );
  assert.equal(
    pushConfirmMessage({ people: 1, plans: 1, campus: 'Greer' }),
    'Push 1 person to 1 Greer plan? Requests will still need to go out from Planning Center.'
  );
  const proposal = {
    rows: [{ key: 'pl1', planId: 'pl1', date: '2026-12-06' }, { key: 'pl2', planId: 'pl2', date: '2026-12-13' }],
    schedule: {
      pl1: { Vocals: ['Hannah Williams', 'Chris Davis'], 'Keys (Shadow)': ['Shadow Person'], Drums: ['', 'Will Vaughan'] },
      pl2: { Vocals: ['Hannah Williams'] },
    },
  };
  const list = proposalAssignments(proposal);
  assert.equal(list.length, 4, 'shadow positions and blanks are left out');
  assert.deepEqual(list.map((a) => `${a.planId}|${a.position}|${a.name}`), [
    'pl1|Vocals|Hannah Williams',
    'pl1|Vocals|Chris Davis',
    'pl1|Drums|Will Vaughan',
    'pl2|Vocals|Hannah Williams',
  ]);
  assert.deepEqual(pushCounts(proposal), { people: 4, plans: 2 });
  const edited = { pl1: { Vocals: ['Chris Davis'] } };
  assert.deepEqual(pushCounts(proposal, edited), { people: 1, plans: 1 }, 'saved edits win when given');
  // The function core uses the same assignment rule.
  assert.deepEqual(serverAssignments(proposal).map((a) => `${a.planId}|${a.position}|${a.name}`), list.map((a) => `${a.planId}|${a.position}|${a.name}`));
});

test('push summary and state view use plain words and keep failed names and reasons', () => {
  assert.equal(pushSummaryMessage(3, 2, 1), 'Added 3 people. 2 already there. 1 skipped.');
  assert.equal(pushSummaryMessage(1, 0, 0), 'Added 1 person. 0 already there. 0 skipped.');
  const ok = pushStateView({
    ok: true,
    added: 3,
    already: 2,
    failed: [{ name: 'Chris Davis', date: '2026-12-06', position: 'Vocals', reason: 'Person is not on this team' }],
    pushed_at: '2026-12-26T14:00:00.000Z',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.message, 'Added 3 people. 2 already there. 1 skipped.');
  assert.equal(ok.failed[0].name, 'Chris Davis');
  assert.equal(ok.failed[0].reason, 'Person is not on this team');

  assert.equal(pushStateView({ not_deployed: true }).message, PUSH_NOT_SETUP_MESSAGE);
  assert.equal(pushStateView({ ok: false, code: 'not_set_up' }).message, PUSH_NOT_SETUP_MESSAGE);
  assert.equal(pushStateView({ ok: false, code: 'forbidden' }).message, PUSH_FORBIDDEN_MESSAGE);
  assert.equal(pushStateView({ ok: false, code: 'wrong_campus' }).message, PUSH_WRONG_CAMPUS_MESSAGE);
  assert.equal(pushStateView({ ok: false, code: 'no_proposal' }).message, PUSH_NO_PROPOSAL_MESSAGE);
  assert.equal(pushStateView({ ok: false, code: 'empty' }).message, PUSH_EMPTY_MESSAGE);
  assert.equal(pushStateView({ ok: false, code: 'write_forbidden' }).message, PUSH_WRITE_REFUSED_MESSAGE);
  assert.equal(pushStateView({ ok: false }).message, PUSH_FAILED_MESSAGE);
  for (const text of [
    PUSH_NOT_SETUP_MESSAGE,
    PUSH_FAILED_MESSAGE,
    PUSH_FORBIDDEN_MESSAGE,
    PUSH_WRONG_CAMPUS_MESSAGE,
    PUSH_NO_PROPOSAL_MESSAGE,
    PUSH_EMPTY_MESSAGE,
    PUSH_WRITE_REFUSED_MESSAGE,
    pushConfirmMessage({ people: 24, plans: 3, campus: 'Greer' }),
  ]) {
    assert.ok(!/github|workflow|repository|repo\b|token/i.test(text), `plain wording: ${text}`);
  }
});

test('home campus guard: only the home campus folder can be pushed, by an editor', () => {
  const admin = allowAdmin();
  assert.deepEqual(pushGuard(admin, GREER, FOLDERS), { allowed: true, code: '', message: '', campus: 'Greer' });
  const wrong = pushGuard(admin, SPARTANBURG, FOLDERS);
  assert.equal(wrong.allowed, false);
  assert.equal(wrong.code, 'wrong_campus');
  assert.equal(wrong.message, PUSH_WRONG_CAMPUS_MESSAGE);

  // Same answer from the function core.
  assert.equal(campusLabel(FOLDERS[0]), 'Greer');
  assert.equal(campusLabel(FOLDERS[1]), 'Spartanburg');
  assert.equal(folderCampusLabel(FOLDERS[0]), 'Greer');
  assert.equal(folderCampusLabel(FOLDERS[1]), 'Spartanburg');
  assert.equal(serverPushGuard(admin, GREER, FOLDERS).allowed, true);
  assert.equal(serverPushGuard(admin, SPARTANBURG, FOLDERS).code, 'wrong_campus');

  // The admin override and the name prefix also count as the campus.
  const override = FOLDERS.map((f) => (f.id === SPARTANBURG ? { ...f, campus: 'Greer' } : f));
  assert.equal(pushGuard(admin, SPARTANBURG, override).allowed, true);
  assert.equal(serverPushGuard(admin, SPARTANBURG, override).allowed, true);

  // Viewer and non-home editor cannot push.
  const viewer = { ...admin, role: 'viewer' };
  assert.equal(pushGuard(viewer, GREER, FOLDERS).code, 'forbidden');
  assert.equal(serverPushGuard(viewer, GREER, FOLDERS).code, 'forbidden');
  const otherEditor = {
    email: 'leader@example.com',
    role: 'editor',
    is_admin: false,
    active: true,
    folders: [GREER, SPARTANBURG],
    home_folder: GREER,
  };
  assert.equal(pushGuard(otherEditor, SPARTANBURG, FOLDERS).code, 'forbidden');
  assert.equal(pushGuard(otherEditor, GREER, FOLDERS).allowed, true);
  // An admin with no home_folder falls back to the first enabled visible folder.
  assert.equal(pushGuard({ ...admin, home_folder: null }, SPARTANBURG, FOLDERS).code, 'wrong_campus');
  assert.equal(pushGuard({ ...admin, home_folder: null }, GREER, FOLDERS).allowed, true);
});

// ---------- 2. Push core: add, skip, report, mark ----------

test('push-pco adds each unassigned person to their position, skips people already there, and marks the proposal pushed', async () => {
  const { fetchImpl, calls } = setup();
  const res = await handlePushPco(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-26T14:00:00Z') });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.added, 3);
  assert.equal(body.already, 2);
  assert.deepEqual(body.failed, []);
  assert.equal(body.total, 5);
  assert.equal(body.plans, 2);
  assert.equal(body.pushed, true);
  assert.equal(body.pushed_at, '2026-12-26T14:00:00.000Z');

  const posts = calls.filter((c) => c.method === 'POST' && /pco\.test/.test(c.url));
  assert.equal(posts.length, 3, 'one POST per person not already there');
  assert.deepEqual(posts.map((c) => c.url.split('/services/v2')[1].split('?')[0]).sort(), [
    '/service_types/1620967/plans/pl1/team_members',
    '/service_types/1620967/plans/pl2/team_members',
    '/service_types/1620967/plans/pl2/team_members',
  ]);
  const sent = posts.map((c) => JSON.parse(c.body));
  for (const p of sent) {
    assert.equal(p.data.type, 'PlanPerson');
    assert.equal(p.data.attributes.prepare_notification, true, 'prepared notification, no email sent');
    assert.ok(p.data.attributes.person_id);
    assert.ok(p.data.attributes.team_id);
    assert.ok(p.data.attributes.team_position_name);
  }
  const chris = sent.find((p) => p.data.attributes.person_id === 'p3');
  assert.deepEqual(chris.data.attributes, {
    person_id: 'p3',
    team_id: 't2',
    team_position_name: 'Vocals',
    prepare_notification: true,
  });
  const willPl2 = sent.filter((p) => p.data.attributes.person_id === 'p1' && p.data.attributes.team_id === 't1');
  assert.equal(willPl2.length, 1, 'Will was already on pl1, so only pl2 is added');
  const hannah = sent.filter((p) => p.data.attributes.person_id === 'p2');
  assert.equal(hannah.length, 1, 'Hannah was already on pl1, so only pl2 is added');

  // Only the team member add endpoint is written to; no email or notification call.
  for (const c of calls.filter((x) => /pco\.test/.test(x.url))) {
    if (c.method !== 'GET') assert.match(c.url, /\/team_members$/);
    assert.ok(!/send_scheduling|scheduling_emails|notification|email_templates/i.test(c.url), 'no email endpoint called');
  }

  // Pushed marker saved on the schedules row (Supabase only).
  const patches = calls.filter((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url));
  assert.equal(patches.length, 1);
  assert.match(patches[0].url, /folder_id=eq\.1620967&month=eq\.2026-12/);
  const patch = JSON.parse(patches[0].body);
  assert.equal(patch.pushed_at, '2026-12-26T14:00:00.000Z');
  assert.equal(patch.push_summary.added, 3);
  assert.equal(patch.push_summary.already, 2);
  assert.equal(patch.push_summary.skipped, 0);
  assert.equal(patch.push_summary.plans, 2);
  assert.equal(patch.push_summary.by, 'wvaughan@example.com');

  const text = JSON.stringify(body);
  assert.ok(!text.includes('pco-secret') && !text.includes('service-key') && !text.includes('anon-key'), 'no secret in the response');
});

test('push-pco uses saved manual edits and reports each failure with a reason without stopping the push', async () => {
  const row = proposalRow({
    manual_edits: {
      pl1: { 'Worship Leader': ['Will Vaughan'], Vocals: ['Missing Person'], Drums: ['Hannah Williams'] },
      pl2: { Vocals: ['Chris Davis'] },
    },
  });
  const { fetchImpl, calls } = setup({
    row,
    existing: { pl1: [], pl2: [] },
  });
  // Replace the mock for two specific people with real PCO-style errors.
  const inner = fetchImpl;
  const withErrors = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (method === 'POST' && u.includes('/team_members')) {
      const attrs = JSON.parse(init.body).data.attributes;
      if (attrs.team_position_name === 'Drums') {
        calls.push({ url: u, method, body: init.body, headers: init.headers || {} });
        return jsonRes({ errors: [{ detail: 'Person is blocked out on this date' }] }, 404);
      }
      if (attrs.person_id === 'p3') {
        calls.push({ url: u, method, body: init.body, headers: init.headers || {} });
        return jsonRes({ errors: [{ detail: 'Person is not on this team' }] }, 422);
      }
    }
    return inner(url, init);
  };
  const res = await handlePushPco(request(), { fetchImpl: withErrors, env: ENV, now: () => Date.parse('2026-12-26T14:00:00Z') });
  const body = await res.json();
  assert.equal(body.ok, true, 'partial failures do not fail the whole push');
  assert.equal(body.added, 1, 'Will Vaughan still gets added');
  assert.equal(body.already, 0);
  assert.equal(body.failed.length, 3);
  const byName = new Map(body.failed.map((f) => [f.name, f]));
  assert.equal(byName.get('Missing Person').reason, 'Not found in Planning Center.');
  assert.equal(byName.get('Missing Person').position, 'Vocals');
  assert.equal(byName.get('Missing Person').date, '2026-12-06');
  assert.equal(byName.get('Hannah Williams').reason, 'Person is blocked out on this date');
  assert.equal(byName.get('Chris Davis').reason, 'Person is not on this team');

  const posts = calls.filter((c) => c.method === 'POST' && /pco\.test/.test(c.url));
  assert.equal(posts.length, 3, 'the push kept going after the failures');
  assert.ok(posts.every((c) => !JSON.stringify(JSON.parse(c.body).data.attributes).includes('Hannah Williams')), 'saved edits were pushed, not the generated proposal');
  assert.ok(posts.some((c) => JSON.parse(c.body).data.attributes.team_position_name === 'Drums'), 'the manual edit row is included');

  const patch = calls.find((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url));
  const saved = JSON.parse(patch.body);
  assert.equal(saved.push_summary.skipped, 3);
  assert.equal(saved.push_summary.failed.length, 3);
  assert.equal(saved.push_summary.failed[0].name, 'Missing Person');
  assert.ok(saved.push_summary.failed.every((f) => f.reason));
});

test('push-pco stops when Planning Center refuses the write (403) and reports it plainly', async () => {
  let posts = 0;
  const { fetchImpl, calls } = setup({
    existing: { pl1: [], pl2: [] },
    onPost: () => {
      posts += 1;
      return jsonRes({ errors: [{ detail: 'Forbidden' }] }, 403);
    },
  });
  const res = await handlePushPco(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-26T14:00:00Z') });
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'write_forbidden');
  assert.equal(body.message, PUSH_WRITE_REFUSED_MESSAGE);
  assert.equal(body.added, 0);
  assert.equal(posts, 1, 'no further add attempts after a refused connection');
  assert.equal(calls.filter((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url)).length, 0, 'nothing added means not marked pushed');
  assert.equal(body.pushed_at, '');
  const text = JSON.stringify(body);
  assert.ok(!text.includes('pco-secret') && !text.includes('service-key'), 'no secret in the response');
});

test('push-pco guards: read-only users, other campuses, and missing or empty proposals are blocked before any Planning Center call', async () => {
  const viewer = { ...allowAdmin(), role: 'viewer' };
  {
    const { fetchImpl, calls } = setup({ allow: viewer });
    const res = await handlePushPco(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-26T14:00:00Z') });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, 'forbidden');
    assert.equal(body.message, PUSH_FORBIDDEN_MESSAGE);
    assert.equal(calls.filter((c) => /pco\.test/.test(c.url)).length, 0);
  }
  {
    const { fetchImpl, calls } = setup({ row: proposalRow({ folder_id: SPARTANBURG }) });
    const res = await handlePushPco(request(SPARTANBURG), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-26T14:00:00Z') });
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'wrong_campus');
    assert.equal(body.message, PUSH_WRONG_CAMPUS_MESSAGE);
    assert.equal(calls.filter((c) => /pco\.test/.test(c.url)).length, 0, 'no Planning Center call for another campus');
  }
  {
    const { fetchImpl, calls } = setup({ row: null });
    const res = await handlePushPco(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-26T14:00:00Z') });
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'no_proposal');
    assert.equal(body.message, PUSH_NO_PROPOSAL_MESSAGE);
    assert.equal(calls.filter((c) => /pco\.test/.test(c.url)).length, 0);
  }
  {
    const empty = proposalRow();
    empty.data.schedule = {};
    const { fetchImpl, calls } = setup({ row: empty });
    const res = await handlePushPco(request(), { fetchImpl, env: ENV, now: () => Date.parse('2026-12-26T14:00:00Z') });
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'empty');
    assert.equal(body.message, PUSH_EMPTY_MESSAGE);
    assert.equal(calls.filter((c) => /pco\.test/.test(c.url)).length, 0);
  }
});

test('push-pco reports a missing Planning Center secret as not set up', async () => {
  const { fetchImpl } = setup();
  const res = await handlePushPco(request(), {
    fetchImpl,
    env: { SUPABASE_URL: 'https://proj.test', SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'service-key', PCO_CLIENT_ID: 'pco-id', PCO_CLIENT_SECRET: '' },
    now: () => Date.parse('2026-12-26T14:00:00Z'),
  });
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'not_set_up');
  assert.equal(body.message, PUSH_NOT_SETUP_MESSAGE);
});

// ---------- 3. Page: delete proposal and push button ----------

test('page: Delete proposal asks "Delete this proposal?" and removes only the schedules row', () => {
  const app = read('js/app.js');
  assert.match(app, /data-action="delete-proposal"[^>]*>Delete proposal<\/button>/);
  const handlerStart = app.indexOf("if (action === 'delete-proposal')");
  assert.ok(handlerStart > 0);
  const handler = app.slice(handlerStart, app.indexOf("if (action === 'push-pco')", handlerStart));
  assert.match(handler, /if \(!canEdit\(\) \|\| !s \|\| !s\.row\) return;/);
  assert.match(handler, /if \(!confirm\('Delete this proposal\?'\)\) return;/);
  assert.match(handler, /await state\.api\.delete\('schedules', `folder_id=eq\.\$\{enc\(state\.folder\.id\)\}&month=eq\.\$\{enc\(state\.month\)\}`\);/);
  assert.match(handler, /await loadSchedule\(\);/);
  assert.match(handler, /Proposal deleted\. Planning Center was not changed\./);
  assert.ok(!/schedule_history|planningcenteronline|push-pco/.test(handler), 'delete touches only the saved proposal row');
});

test('page: Push to PCO button, confirm, save-then-push, function call, result summary and pushed note', () => {
  const app = read('js/app.js');
  assert.match(app, /data-action="push-pco"[^>]*>\$\{pushing \? 'Pushing…' : 'Push to PCO'\}<\/button>/);
  assert.match(app, /guard = s\.row \? pushGuard\(state\.allow, state\.folder\.id,/);
  assert.ok(app.indexOf('data-action="push-pco"') < app.indexOf('data-action="copy-table"'), 'Push to PCO sits with the other proposal actions');
  const handlerStart = app.indexOf("if (action === 'push-pco')");
  assert.ok(handlerStart > 0);
  const handler = app.slice(handlerStart, app.indexOf('// Rules', handlerStart));
  assert.match(handler, /if \(!canEdit\(\) \|\| !s \|\| !s\.row\) return;/);
  assert.match(handler, /const guard = pushGuard\(state\.allow, state\.folder\.id, /);
  assert.match(handler, /if \(!guard\.allowed\) \{/);
  assert.match(handler, /const counts = pushCounts\(s\.data, s\.schedule\);/);
  assert.match(handler, /const groups = pushConfirmGroups\(s\.data, s\.schedule\);/);
  assert.match(handler, /if \(!confirm\(pushConfirmText\(\{ people: counts\.people, plans: counts\.plans, campus: guard\.campus, groups \}\)\)\) \{/);
  assert.ok(handler.indexOf('if (s.dirty)') > 0, 'unsaved edits are saved before the push');
  const dirtySave = handler.slice(handler.indexOf('if (s.dirty)'), handler.indexOf('const resp = await callPushFunction'));
  assert.match(dirtySave, /manual_edits: clone\(s\.schedule\)/);
  assert.ok(handler.indexOf('if (s.dirty)') < handler.indexOf('callPushFunction('), 'save happens before the function call');
  assert.match(handler, /const resp = await callPushFunction\(\{ folderId: state\.folder\.id, month: state\.month, action: 'push', picks \}\);/);
  assert.match(handler, /state\.pushResult = \{ key, resp \};/);
  assert.match(handler, /await loadSchedule\(\);/);
  assert.match(handler, /const view = pushStateView\(resp\);/);
  assert.match(handler, /toast\(view\.message, view\.ok \? '' : 'bad'\);/);

  // The page calls the push-pco function and never talks to Planning Center directly.
  assert.match(app, /functions\/v1\/push-pco/);
  assert.ok(!/planningcenteronline\.com/.test(app), 'the page never calls Planning Center itself');
  assert.match(app, /\(state\.api\.session && state\.api\.session\.access_token\) \|\| ''/);

  // Result summary with names and reasons, and the pushed marker on the proposal.
  assert.match(app, /function pushedNoteHtml\(row\)/);
  assert.match(app, /Pushed to Planning Center \$\{esc\(when\)\}\.\$\{esc\(counts\)\}/);
  assert.match(app, /row\.pushed_at/);
  assert.match(app, /row\.push_summary/);
  assert.match(app, /function pushResultHtml\(resp\)/);
  assert.match(app, /for \(const f of v\.failed\)/);
  assert.match(app, /f\.name, f\.position, f\.date/);
  assert.match(app, /f\.reason/);
  assert.match(app, /id="pushResultBox"/);
  assert.match(app, /state\.pushResult && state\.pushResult\.key === planKey/);
  assert.match(app, /Push to PCO adds these people to Planning Center; it does not send request emails\./);
  assert.match(app, /Planning Center is only changed when an editor presses Push to PCO\./);
});

// ---------- 4. Only push-pco writes to Planning Center ----------

test('only the push-pco function writes to Planning Center and it never sends emails', () => {
  const core = read('supabase/functions/_shared/push-pco.js');
  const standalone = read('supabase/functions/push-pco/standalone.ts');
  const index = read('supabase/functions/push-pco/index.ts');
  assert.match(index, /import \{ handlePushPco \} from '\.\.\/_shared\/push-pco\.js';/);
  assert.match(index, /Deno\.serve/);
  assert.match(core, /method: 'POST'/);
  assert.equal((core.match(/method:\s*'POST'/g) || []).length, 1, 'one write call: add team member');
  assert.match(core, /plans\/\$\{encodeURIComponent\(planId\)\}\/team_members/);
  assert.match(core, /prepare_notification: true/);
  assert.ok(!/send_scheduling|scheduling_emails|email_templates|notification_sent_at|notification_prepared_at/.test(core), 'no email or notification endpoint');
  // Other writes: two Supabase schedules PATCHes (push marker and undo marker)
  // and one Planning Center DELETE for undo only, which targets a saved team
  // member id.
  const pcoWrites = [...core.matchAll(/method:\s*'(POST|PUT|PATCH|DELETE)'/g)].map((m) => m[1]);
  assert.deepEqual(pcoWrites.sort(), ['DELETE', 'PATCH', 'PATCH', 'POST']);
  assert.equal((core.match(/method:\s*'DELETE'/g) || []).length, 1, 'undo removes one saved plan team member');
  assert.equal((core.match(/method:\s*'POST'/g) || []).length, 1, 'push only adds team members');
  assert.ok(!/method:\s*'PUT'/.test(core), 'nothing replaces an existing person');
  assert.match(core, /async function deleteTeamMember\(/);
  assert.match(core, /team_members\/\$\{encodeURIComponent\(teamMemberId\)\}`/);
  assert.ok(!/fetchImpl\([^)]*pco[^)]*PATCH/.test(core));

  // Single-file copy for dashboard paste: no imports or exports, same logic.
  assert.ok(standalone.length > 10000);
  assert.ok(!/^import\s/m.test(standalone), 'standalone has no imports');
  assert.ok(!/^export\s/m.test(standalone), 'standalone has no exports');
  assert.match(standalone, /function handlePushPco\(/);
  assert.match(standalone, /prepare_notification: true/);
  assert.match(standalone, /Deno\.serve/);
  assert.match(standalone, /plans\/\$\{encodeURIComponent\(planId\)\}\/team_members/);
  assert.match(standalone, /never sends[\s\S]{0,60}scheduling emails/);
  const coreErrors = (core.match(/console\.error\(/g) || []).length;
  const standaloneErrors = (standalone.match(/console\.error\(/g) || []).length;
  assert.ok(coreErrors >= 6, 'errors are logged with safe details');
  assert.equal(standaloneErrors, coreErrors, 'standalone keeps every console.error line');

  // Reads and sync stay read-only toward Planning Center.
  for (const rel of ['supabase/functions/_shared/month-plans.js', 'supabase/functions/month-plans/standalone.ts', 'scripts/pco.mjs', 'scripts/sync.mjs']) {
    const src = read(rel);
    assert.ok(!/team_members[\s\S]{0,160}method:\s*['"](POST|PUT|PATCH|DELETE)['"]/.test(src), `${rel} does not write team members`);
    assert.ok(!/method:\s*['"](POST|PUT|PATCH|DELETE)['"][\s\S]{0,160}team_members/.test(src), `${rel} does not post to team members`);
  }
  // No other file creates a Planning Center plan person.
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        if (name === '.git' || name === 'node_modules' || name === 'out') continue;
        walk(p);
      } else if (/\.(js|mjs|ts|html)$/.test(name)) files.push(p);
    }
  };
  walk(root);
  const planPersonFiles = files
    .filter((p) => !p.includes(`${path.sep}tests${path.sep}`))
    .filter((p) => !p.includes(`${path.sep}push-pco${path.sep}`) && !p.endsWith(`${path.sep}_shared${path.sep}push-pco.js`))
    .filter((p) => /type:\s*'PlanPerson'/.test(fs.readFileSync(p, 'utf8')))
    .map((p) => path.relative(root, p));
  assert.deepEqual(planPersonFiles, [], 'only push-pco builds a Planning Center PlanPerson');
});

// ---------- 5. SQL and docs ----------

test('schema adds the pushed marker columns and the service role grants push-pco needs', () => {
  const sql = read('sql/schema.sql');
  assert.match(sql, /alter table public\.schedules add column if not exists pushed_at timestamptz;/);
  assert.match(sql, /alter table public\.schedules add column if not exists push_summary jsonb;/);
  assert.match(sql, /grant select, update on public\.schedules to service_role;/);
  assert.match(sql, /grant select on public\.service_types to service_role;/);
  // Safe to run again: the new columns use IF NOT EXISTS.
  assert.ok(!/drop table/i.test(sql));
  const setup = read('SETUP.md');
  assert.match(setup, /push-pco/);
  assert.match(setup, /standalone\.ts/);
  const readme = read('README.md');
  assert.match(readme, /Push to PCO/);
  assert.match(readme, /prepare_notification: true/);
  assert.match(readme, /Delete proposal/);
});
