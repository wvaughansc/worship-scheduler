// Round 12: past months cannot be picked, the push confirm lists every person
// with their date, names with more than one Planning Center match are picked by
// the leader, and Undo removes only the people the last push added.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handlePushPco } from '../supabase/functions/_shared/push-pco.js';
import {
  PAST_MONTH_PICK_MESSAGE,
  UNDO_NOTHING_MESSAGE,
  UNDO_FAILED_MESSAGE,
  PUSH_FORBIDDEN_MESSAGE,
  PUSH_WRONG_CAMPUS_MESSAGE,
  PUSH_WRITE_REFUSED_MESSAGE,
  pushConfirmGroups,
  pushConfirmText,
  undoConfirmText,
  undoSummaryMessage,
  undoStateView,
} from '../engine/schedule-view.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const GREER = '1620967';
const NOW = () => Date.parse('2026-12-26T14:00:00Z');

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
      { name: 'John Smith', personId: '', positions: ['Vocals'] },
    ],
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
];

const people = () => [
  { id: 'p1', attributes: { full_name: 'Will Vaughan' } },
  { id: 'p4', attributes: { full_name: 'John Smith' } },
  { id: 'p5', attributes: { full_name: 'John Smith' } },
];

const proposalRow = (overrides = {}) => ({
  folder_id: GREER,
  month: '2027-03',
  manual_edits: null,
  pushed_at: null,
  push_summary: null,
  data: {
    rows: [{ key: 'pl1', planId: 'pl1', date: '2027-03-07', title: 'GR | March 7' }],
    schedule: {
      pl1: {
        'Worship Leader': ['Will Vaughan'],
        Vocals: ['John Smith'],
      },
    },
  },
  ...overrides,
});

const request = (body) =>
  new Request('https://proj.test/functions/v1/push-pco', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

function setup(options = {}) {
  const calls = [];
  const row = options.row !== undefined ? options.row : proposalRow();
  const existing = options.existing || { pl1: [] };
  const deletes = options.deletes || {};
  let posted = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ url: u, method, body: init.body || '' });
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'wvaughan@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes([allowAdmin()]);
    if (u.startsWith('https://proj.test/rest/v1/service_types')) return jsonRes(FOLDERS);
    if (u.startsWith('https://proj.test/rest/v1/schedules')) {
      if (method === 'GET') return jsonRes(row ? [row] : []);
      if (method === 'PATCH') return new Response(null, { status: 204 });
    }
    if (u.startsWith('https://pco.test/services/v2/service_types/1620967/team_positions')) return jsonRes({ data: teamPositions() });
    if (u === 'https://pco.test/services/v2/people?per_page=100&offset=0') return jsonRes({ data: people() });
    if (u.startsWith('https://pco.test/services/v2/people/p4/emails')) return jsonRes({ data: [{ attributes: { address: 'john.old@example.com' } }] });
    if (u.startsWith('https://pco.test/services/v2/people/p5/emails')) return jsonRes({ data: [{ attributes: { address: 'john.new@example.com' } }] });
    if (u === 'https://pco.test/services/v2/people/p4') return jsonRes({ data: { attributes: { grade: '11' } } });
    if (u === 'https://pco.test/services/v2/people/p5') return jsonRes({ data: { attributes: { grade: '12' } } });
    const tm = /\/service_types\/1620967\/plans\/(pl\d+)\/team_members(?:\/([^?]+))?(?:\?|$)/.exec(u);
    if (tm) {
      const planId = tm[1];
      const memberId = tm[2] || '';
      if (method === 'GET') return jsonRes({ data: existing[planId] || [] });
      if (method === 'POST') {
        posted += 1;
        return jsonRes({ data: { id: `900${posted}` } }, 201);
      }
      if (method === 'DELETE') {
        const key = `${planId}:${memberId}`;
        const scripted = deletes[key];
        if (scripted) return new Response(scripted === 204 ? null : JSON.stringify({ errors: [{ detail: 'Not allowed' }] }), { status: scripted });
        return new Response(null, { status: 204 });
      }
    }
    return jsonRes({ errors: [{ detail: 'Unknown route' }] }, 404);
  };
  return { fetchImpl, calls };
}

// ---------- 1. Confirm list and undo text ----------

test('push confirm lists every person with their plan date beside them, and keeps the counts line', () => {
  const proposal = {
    rows: [
      { key: 'pl1', planId: 'pl1', date: '2027-03-07', label: 'Sun., Mar 7' },
      { key: 'pl2', planId: 'pl2', date: '2027-03-14', label: 'Sun., Mar 14' },
    ],
    schedule: {
      pl1: { 'Worship Leader': ['Will Vaughan'], Vocals: ['Hannah Williams', 'Chris Davis'], 'Keys (Shadow)': ['Shadow Person'] },
      pl2: { Vocals: ['Hannah Williams'] },
    },
  };
  const groups = pushConfirmGroups(proposal);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].label, 'Sun., Mar 7');
  assert.deepEqual(groups[0].people, [
    { name: 'Will Vaughan', position: 'Worship Leader' },
    { name: 'Hannah Williams', position: 'Vocals' },
    { name: 'Chris Davis', position: 'Vocals' },
  ]);
  assert.equal(groups[1].label, 'Sun., Mar 14');

  const text = pushConfirmText({ people: 4, plans: 2, campus: 'Greer', groups });
  assert.ok(text.startsWith('Push 4 people to 2 Greer plans? Requests will still need to go out from Planning Center.'));
  assert.match(text, /\nSun\., Mar 7\n- Will Vaughan, Worship Leader\n- Hannah Williams, Vocals\n- Chris Davis, Vocals\n/);
  assert.match(text, /\nSun\., Mar 14\n- Hannah Williams, Vocals/);
  assert.ok(!/Shadow Person/.test(text), 'shadow positions stay out of the confirm');
  // One short line per person, so it reads on a phone.
  for (const line of text.split('\n').filter((l) => l.startsWith('- '))) {
    assert.ok(line.length < 60, `short line: ${line}`);
  }
  // Saved edits are what get pushed, so they are what the confirm lists.
  const edited = { pl1: { Vocals: ['Chris Davis'] }, pl2: {} };
  const editedText = pushConfirmText({ people: 1, plans: 1, campus: 'Greer', groups: pushConfirmGroups(proposal, edited) });
  assert.match(editedText, /- Chris Davis, Vocals/);
  assert.ok(!/Will Vaughan/.test(editedText));
  assert.ok(!/Created by|github|workflow|repository|token/i.test(text));
});

test('undo helpers: confirm lists who will be removed, summary and state view use plain words', () => {
  const members = [
    { planId: 'pl1', teamMemberId: 'tm1', personId: 'p1', name: 'Will Vaughan', date: '2027-03-07', position: 'Worship Leader' },
    { planId: 'pl2', teamMemberId: 'tm2', personId: 'p2', name: 'Hannah Williams', date: '2027-03-14', position: 'Vocals' },
  ];
  const text = undoConfirmText(members);
  assert.match(text, /^Remove 2 people that the last push added to Planning Center\?/);
  assert.match(text, /Only those people will be removed\. Everyone else on each plan stays\./);
  assert.match(text, /\nSun\., Mar 7\n- Will Vaughan, Worship Leader/);
  assert.match(text, /\nSun\., Mar 14\n- Hannah Williams, Vocals/);
  assert.equal(undoSummaryMessage(2, 1, 0), 'Removed 2 people from Planning Center. 1 already removed there. 0 skipped.');
  assert.equal(undoSummaryMessage(1, 0, 0), 'Removed 1 person from Planning Center. 0 already removed there. 0 skipped.');

  const ok = undoStateView({ ok: true, action: 'undo', removed: 2, already_gone: 1, failed: [], cleared: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.message, 'Removed 2 people from Planning Center. 1 already removed there. 0 skipped.');
  assert.equal(ok.cleared, true);
  assert.equal(undoStateView({ ok: false, code: 'nothing_to_undo' }).message, UNDO_NOTHING_MESSAGE);
  assert.equal(undoStateView({ ok: false, code: 'forbidden' }).message, PUSH_FORBIDDEN_MESSAGE);
  assert.equal(undoStateView({ ok: false, code: 'wrong_campus' }).message, PUSH_WRONG_CAMPUS_MESSAGE);
  assert.equal(undoStateView({ ok: false, code: 'write_forbidden' }).message, PUSH_WRITE_REFUSED_MESSAGE);
  assert.equal(undoStateView({ ok: false }).message, UNDO_FAILED_MESSAGE);
  const failed = undoStateView({ ok: false, code: 'write_forbidden', removed: 1, already_gone: 0, failed: [{ name: 'Hannah Williams', date: '2027-03-14', position: 'Vocals', reason: 'Not allowed' }] });
  assert.equal(failed.failed[0].name, 'Hannah Williams');
  for (const m of [UNDO_NOTHING_MESSAGE, UNDO_FAILED_MESSAGE, PAST_MONTH_PICK_MESSAGE]) {
    assert.ok(!/github|workflow|repository|repo\b|token/i.test(m), `plain wording: ${m}`);
  }
});

// ---------- 2. Core check action and picks ----------

test('check action returns ambiguous names with candidate details and writes nothing', async () => {
  const { fetchImpl, calls } = setup();
  const res = await handlePushPco(request({ folderId: GREER, month: '2027-03', action: 'check' }), { fetchImpl, env: ENV, now: NOW });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.action, 'check');
  assert.equal(body.total, 2);
  assert.equal(body.plans, 1);
  assert.deepEqual(body.ambiguous, [
    {
      name: 'John Smith',
      candidates: [
        { id: 'p4', name: 'John Smith', detail: 'Grade 11 · john.old@example.com' },
        { id: 'p5', name: 'John Smith', detail: 'Grade 12 · john.new@example.com' },
      ],
    },
  ]);
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0, 'check makes no writes at all');
  assert.ok(calls.filter((c) => /pco\.test/.test(c.url)).every((c) => c.method === 'GET'));
  assert.ok(!JSON.stringify(body).includes('pco-secret') && !JSON.stringify(body).includes('service-key'));
});

test('push uses the picked Planning Center person, and leaves unpicked ambiguous names skipped with the reason', async () => {
  // Picked: p5 for John Smith.
  {
    const { fetchImpl, calls } = setup();
    const res = await handlePushPco(
      request({ folderId: GREER, month: '2027-03', action: 'push', picks: { 'John Smith': 'p5' } }),
      { fetchImpl, env: ENV, now: NOW }
    );
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.added, 2);
    assert.deepEqual(body.failed, []);
    const posts = calls.filter((c) => c.method === 'POST' && /pco\.test/.test(c.url));
    const sent = posts.map((c) => JSON.parse(c.body).data.attributes);
    assert.ok(sent.some((a) => a.person_id === 'p5' && a.team_position_name === 'Vocals'), 'the picked person id is used');
    assert.ok(!sent.some((a) => a.person_id === 'p4'), 'the other John Smith is not added');
    const patch = JSON.parse(calls.find((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url)).body);
    assert.deepEqual(patch.push_summary.picks, { 'John Smith': 'p5' });
    assert.equal(patch.push_summary.added_members.length, 2);
    const john = patch.push_summary.added_members.find((m) => m.name === 'John Smith');
    assert.deepEqual(john, {
      planId: 'pl1',
      teamMemberId: '9002',
      personId: 'p5',
      name: 'John Smith',
      date: '2027-03-07',
      position: 'Vocals',
    });
  }
  // No pick (left as Skip): John Smith is skipped with the reason and reported.
  {
    const { fetchImpl, calls } = setup();
    const res = await handlePushPco(
      request({ folderId: GREER, month: '2027-03', action: 'push', picks: {} }),
      { fetchImpl, env: ENV, now: NOW }
    );
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.added, 1, 'Will Vaughan is still added');
    assert.equal(body.failed.length, 1);
    assert.equal(body.failed[0].name, 'John Smith');
    assert.equal(body.failed[0].reason, 'More than one person in Planning Center has this name.');
    const posts = calls.filter((c) => c.method === 'POST' && /pco\.test/.test(c.url));
    assert.equal(posts.length, 1);
    const patch = JSON.parse(calls.find((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url)).body);
    assert.deepEqual(patch.push_summary.picks, {});
    assert.equal(patch.push_summary.added_members.length, 1);
    assert.equal(patch.push_summary.added_members[0].personId, 'p1');
  }
  // A pick that is not one of the real candidates is not used.
  {
    const { fetchImpl, calls } = setup();
    const res = await handlePushPco(
      request({ folderId: GREER, month: '2027-03', action: 'push', picks: { 'John Smith': 'p999' } }),
      { fetchImpl, env: ENV, now: NOW }
    );
    const body = await res.json();
    assert.equal(body.added, 1);
    assert.equal(body.failed[0].name, 'John Smith');
    assert.equal(body.failed[0].reason, 'More than one person in Planning Center has this name.');
    const posts = calls.filter((c) => c.method === 'POST' && /pco\.test/.test(c.url));
    assert.ok(!posts.some((c) => JSON.parse(c.body).data.attributes.person_id === 'p999'));
  }
});

// ---------- 3. Undo ----------

const undoRow = (members) =>
  proposalRow({
    pushed_at: '2026-12-26T14:00:00.000Z',
    push_summary: {
      added: members.length,
      already: 0,
      skipped: 0,
      failed: [],
      total: members.length,
      plans: 1,
      by: 'wvaughan@example.com',
      picks: {},
      added_members: members,
    },
  });

test('undo removes only the team member ids saved by the last push, skips already gone people, and clears the push marker', async () => {
  const members = [
    { planId: 'pl1', teamMemberId: 'tm1', personId: 'p1', name: 'Will Vaughan', date: '2027-03-07', position: 'Worship Leader' },
    { planId: 'pl2', teamMemberId: 'tm2', personId: 'p2', name: 'Hannah Williams', date: '2027-03-14', position: 'Vocals' },
  ];
  const { fetchImpl, calls } = setup({ row: undoRow(members), deletes: { 'pl2:tm2': 404 } });
  const res = await handlePushPco(request({ folderId: GREER, month: '2027-03', action: 'undo' }), { fetchImpl, env: ENV, now: NOW });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.action, 'undo');
  assert.equal(body.removed, 1);
  assert.equal(body.already_gone, 1);
  assert.deepEqual(body.failed, []);
  assert.equal(body.cleared, true);

  const deletes = calls.filter((c) => c.method === 'DELETE');
  assert.equal(deletes.length, 2, 'only the two saved team members are removed');
  assert.deepEqual(deletes.map((c) => c.url.split('/services/v2')[1]).sort(), [
    '/service_types/1620967/plans/pl1/team_members/tm1',
    '/service_types/1620967/plans/pl2/team_members/tm2',
  ]);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'undo never adds anyone');
  const patch = calls.find((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url));
  assert.deepEqual(JSON.parse(patch.body), { pushed_at: null, push_summary: null });
});

test('undo keeps the remaining undo record when a person cannot be removed, and reports why', async () => {
  const members = [
    { planId: 'pl1', teamMemberId: 'tm1', personId: 'p1', name: 'Will Vaughan', date: '2027-03-07', position: 'Worship Leader' },
    { planId: 'pl1', teamMemberId: 'tm2', personId: 'p2', name: 'Hannah Williams', date: '2027-03-07', position: 'Vocals' },
  ];
  const { fetchImpl, calls } = setup({ row: undoRow(members), deletes: { 'pl1:tm2': 500 } });
  const res = await handlePushPco(request({ folderId: GREER, month: '2027-03', action: 'undo' }), { fetchImpl, env: ENV, now: NOW });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.removed, 1);
  assert.equal(body.already_gone, 0);
  assert.equal(body.cleared, false);
  assert.equal(body.failed.length, 1);
  assert.equal(body.failed[0].name, 'Hannah Williams');
  assert.ok(body.failed[0].reason);
  const patch = JSON.parse(calls.find((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url)).body);
  assert.ok(!('pushed_at' in patch), 'the proposal stays marked pushed while the undo record has a person left');
  assert.deepEqual(patch.push_summary.added_members.map((m) => m.teamMemberId), ['tm2']);
  assert.equal(patch.push_summary.picks !== undefined, true, 'the rest of the summary is kept');
});

test('undo with no undo record says there is nothing to undo and makes no Planning Center call', async () => {
  const row = proposalRow({ pushed_at: '2026-12-26T14:00:00.000Z', push_summary: { added: 0, already: 2 } });
  const { fetchImpl, calls } = setup({ row });
  const res = await handlePushPco(request({ folderId: GREER, month: '2027-03', action: 'undo' }), { fetchImpl, env: ENV, now: NOW });
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'nothing_to_undo');
  assert.equal(body.message, UNDO_NOTHING_MESSAGE);
  assert.equal(calls.filter((c) => /pco\.test/.test(c.url)).length, 0);
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0);
});

test('a new push replaces the old undo record, and push never deletes or changes anyone', async () => {
  const oldMembers = [{ planId: 'pl1', teamMemberId: 'tm-old', personId: 'p9', name: 'Old Person', date: '2027-03-07', position: 'Vocals' }];
  const row = proposalRow({
    pushed_at: '2026-12-20T14:00:00.000Z',
    push_summary: { added: 1, already: 0, added_members: oldMembers, picks: {} },
  });
  const { fetchImpl, calls } = setup({ row });
  const res = await handlePushPco(
    request({ folderId: GREER, month: '2027-03', action: 'push', picks: { 'John Smith': 'p5' } }),
    { fetchImpl, env: ENV, now: NOW }
  );
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0, 'push is add-only');
  const patch = JSON.parse(calls.find((c) => c.method === 'PATCH' && /rest\/v1\/schedules/.test(c.url)).body);
  const ids = patch.push_summary.added_members.map((m) => m.teamMemberId);
  assert.deepEqual(ids, ['9001', '9002']);
  assert.ok(!ids.includes('tm-old'), 'the undo record is replaced by the new push only');
});

// ---------- 4. Page wiring, month picker and docs ----------

test('page: past months cannot be picked, past links are ignored, and the min month follows America/New_York', () => {
  const app = read('js/app.js');
  assert.match(app, /import \{[^}]*currentMonth[^}]*isPastMonth[^}]*\} from '\.\.\/engine\/dates\.js';|import \{[^}]*isPastMonth[^}]*currentMonth[^}]*\} from '\.\.\/engine\/dates\.js';/);
  assert.match(app, /const minMonth = currentMonth\(\);/);
  assert.match(app, /<input type="month" id="monthInput" value="\$\{esc\(state\.month\)\}" min="\$\{esc\(minMonth\)\}" data-change="schedule-month" aria-label="Month">/);
  // A past month typed into the picker is rejected and the old month stays.
  const change = app.slice(app.indexOf("if (change === 'schedule-month')"), app.indexOf("if (change === 'show-av')"));
  assert.match(change, /if \(isPastMonth\(v\)\) \{\n\s+el\.value = state\.month;\n\s+toast\(PAST_MONTH_PICK_MESSAGE, 'bad'\);\n\s+return;\n\s+\}/);
  // A past ?month= link falls back to the next upcoming month.
  assert.match(app, /if \(isPastMonth\(state\.month\)\) state\.month = defaultScheduleMonth\(\);/);
  assert.ok(app.indexOf('if (isPastMonth(state.month)) state.month = defaultScheduleMonth();') < app.indexOf('showApp();\n    initShell();'));
  // Plain month words and the past-month warning stay next to the picker.
  assert.match(app, /id="monthChosen" aria-live="polite">\$\{esc\(chosen\)\}<\/strong>/);
  assert.match(app, /id="monthPastWarning" role="status"/);
});

test('page: push checks names first, asks for a pick on duplicate names, confirms with names and dates, and shows Undo push', () => {
  const app = read('js/app.js');
  const handlerStart = app.indexOf("if (action === 'push-pco')");
  const handler = app.slice(handlerStart, app.indexOf("if (action === 'undo-push')", handlerStart));
  assert.match(handler, /const check = await callPushFunction\(\{ folderId: state\.folder\.id, month: state\.month, action: 'check' \}\);/);
  assert.match(handler, /if \(ambiguous\.length\) \{\n\s+const chosen = await askAmbiguousPicks\(ambiguous\);/);
  assert.match(handler, /if \(!chosen\) \{/);
  assert.match(handler, /const groups = pushConfirmGroups\(s\.data, s\.schedule\);/);
  assert.match(handler, /if \(!confirm\(pushConfirmText\(\{ people: counts\.people, plans: counts\.plans, campus: guard\.campus, groups \}\)\)\) \{/);
  assert.match(handler, /const resp = await callPushFunction\(\{ folderId: state\.folder\.id, month: state\.month, action: 'push', picks \}\);/);
  assert.ok(handler.indexOf("action: 'check'") < handler.indexOf('askAmbiguousPicks('));
  assert.ok(handler.indexOf('askAmbiguousPicks(') < handler.indexOf('pushConfirmText('));
  assert.ok(handler.indexOf('pushConfirmText(') < handler.indexOf("action: 'push'"));
  // Picker popup: a dropdown per duplicated name, Skip option, Cancel and Continue.
  assert.match(app, /function askAmbiguousPicks\(ambiguous\)/);
  assert.match(app, /<option value="">Skip this person<\/option>/);
  assert.match(app, /id="pickCancel">Cancel<\/button>/);
  assert.match(app, /id="pickContinue">Continue<\/button>/);
  assert.match(app, /wrap\.querySelector\('#pickCancel'\)\.addEventListener\('click', \(\) => close\(null\)\);/);
  assert.match(app, /if \(sel\.value\) picks\[sel\.dataset\.name\] = sel\.value;/);

  // Undo button and handler.
  assert.match(app, /data-action="undo-push"[^>]*>Undo push<\/button>/);
  const undoStart = app.indexOf("if (action === 'undo-push')");
  assert.ok(undoStart > 0);
  const undo = app.slice(undoStart, app.indexOf('// Rules', undoStart));
  assert.match(undo, /if \(!canEdit\(\) \|\| !s \|\| !s\.row\) return;/);
  assert.match(undo, /const undoList = \(s\.row\.push_summary && Array\.isArray\(s\.row\.push_summary\.added_members\)\) \? s\.row\.push_summary\.added_members : \[\];/);
  assert.match(undo, /if \(!confirm\(undoConfirmText\(undoList\)\)\) return;/);
  assert.match(undo, /const resp = await callPushFunction\(\{ folderId: state\.folder\.id, month: state\.month, action: 'undo' \}\);/);
  assert.match(undo, /state\.pushResult = \{ key, resp \};/);
  assert.match(undo, /if \(key === `\$\{state\.folder\.id\}\|\$\{state\.month\}`\) await loadSchedule\(\);/);
  assert.match(undo, /const view = undoStateView\(resp\);/);
  assert.match(undo, /toast\(view\.message, view\.ok \? '' : 'bad'\);/);
  // Result box shows the undo result too.
  assert.match(app, /function undoResultHtml\(resp\)/);
  assert.match(app, /state\.pushResult\.resp && state\.pushResult\.resp\.action === 'undo'/);
  assert.match(app, /undoResultHtml\(state\.pushResult\.resp\)/);
  // No direct Planning Center call in the page (month link stays read-only).
  assert.ok(!/planningcenteronline\.com/.test(app));
});

test('standalone function and docs cover the pick step and undo', () => {
  const standalone = read('supabase/functions/push-pco/standalone.ts');
  assert.ok(!/^import\s/m.test(standalone) && !/^export\s/m.test(standalone));
  assert.match(standalone, /function deleteTeamMember\(/);
  assert.match(standalone, /action === 'undo'/);
  assert.match(standalone, /action === 'check'/);
  assert.match(standalone, /added_members: addedMembers/);
  const readme = read('README.md');
  assert.match(readme, /Undo push/);
  assert.match(readme, /added_members/);
  assert.match(readme, /action: 'check'/);
  assert.match(readme, /past months cannot be chosen/i);
  const setup = read('SETUP.md');
  assert.match(setup, /Undo push/);
  assert.match(setup, /more than one Planning Center person/i);
  assert.match(setup, /cannot be picked/i);
});
