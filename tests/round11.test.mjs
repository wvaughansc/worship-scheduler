// Round 11: block pushing past months (page and push-pco function), and make
// the chosen month and year clear next to the month picker so a wrong year is
// easy to spot. Run and delete behavior stay the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  currentMonth,
  isPastMonth,
  defaultScheduleMonth,
  monthLabel,
} from '../engine/dates.js';
import {
  PUSH_PAST_MONTH_MESSAGE,
  pushMonthGuard,
  monthPastWarning,
  pushStateView,
} from '../engine/schedule-view.js';
import {
  handlePushPco,
  isPastMonth as serverIsPastMonth,
  currentMonthInTz,
} from '../supabase/functions/_shared/push-pco.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const GREER = '1620967';
const PAST_MONTH_MESSAGE = "You can't push a past month. Check the year.";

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

test('past month is judged in America/New_York: March 2026 is past, December 2026 is current, 2027 is future', () => {
  const dec26 = new Date('2026-12-26T16:00:00Z');
  assert.equal(currentMonth(dec26), '2026-12');
  assert.equal(isPastMonth('2026-03', dec26), true);
  assert.equal(isPastMonth('2026-11', dec26), true);
  assert.equal(isPastMonth('2026-12', dec26), false);
  assert.equal(isPastMonth('2027-01', dec26), false);
  assert.equal(isPastMonth('2027-03', dec26), false);
  assert.equal(isPastMonth('not-a-month', dec26), false, 'bad input is left to the format check');

  // Time zone edge: 03:00 UTC on Jan 1 is still 10:00 PM Dec 31 in New York.
  const newYearUtc = new Date('2027-01-01T03:00:00Z');
  assert.equal(currentMonth(newYearUtc), '2026-12');
  assert.equal(currentMonth(newYearUtc, 'UTC'), '2027-01');
  assert.equal(isPastMonth('2026-12', newYearUtc), false);
  assert.equal(isPastMonth('2026-12', newYearUtc, 'UTC'), true);
  assert.equal(isPastMonth('2027-01', newYearUtc), false);

  // Same rule and answer in the push-pco function core.
  const ms = dec26.getTime();
  assert.equal(currentMonthInTz(ms), '2026-12');
  assert.equal(serverIsPastMonth('2026-03', ms), true);
  assert.equal(serverIsPastMonth('2026-12', ms), false);
  assert.equal(serverIsPastMonth('2027-03', ms), false);
  assert.equal(serverIsPastMonth('2026-12', newYearUtc.getTime()), false, 'still December in New York');
});

test('month picker shows the month in plain words, warns for past months, and opens on the next upcoming month', () => {
  const dec26 = new Date('2026-12-26T16:00:00Z');
  assert.equal(monthLabel('2027-03'), 'March 2027');
  assert.equal(defaultScheduleMonth(dec26), '2027-01', 'Schedule tab opens on the next upcoming month');
  assert.equal(defaultScheduleMonth(new Date('2027-01-15T12:00:00Z')), '2027-02');
  assert.equal(defaultScheduleMonth(new Date('2027-01-01T03:00:00Z')), '2027-01', 'year boundary in New York time');

  assert.equal(pushMonthGuard('2026-03', dec26).allowed, false);
  assert.equal(pushMonthGuard('2026-03', dec26).code, 'past_month');
  assert.equal(pushMonthGuard('2026-03', dec26).message, PAST_MONTH_MESSAGE);
  assert.equal(pushMonthGuard('2026-12', dec26).allowed, true);
  assert.equal(pushMonthGuard('2027-03', dec26).allowed, true);

  const warn = monthPastWarning('2026-03', dec26);
  assert.match(warn, /March 2026/);
  assert.match(warn, /past/);
  assert.match(warn, /Check the year\./);
  assert.equal(monthPastWarning('2027-03', dec26), '');
  assert.equal(monthPastWarning('2026-12', dec26), '');

  // Plain state view for the function's past_month refusal.
  const view = pushStateView({ ok: false, code: 'past_month' });
  assert.equal(view.ok, false);
  assert.equal(view.message, PAST_MONTH_MESSAGE);
  assert.equal(PUSH_PAST_MONTH_MESSAGE, PAST_MONTH_MESSAGE);
  assert.ok(!/github|workflow|repository|repo\b|token/i.test(PAST_MONTH_MESSAGE), 'plain wording');
});

test('push-pco refuses a past month before any Planning Center call or saved push marker', async () => {
  const calls = [];
  const row = {
    folder_id: GREER,
    month: '2026-03',
    manual_edits: null,
    pushed_at: null,
    push_summary: null,
    data: {
      rows: [{ key: 'pl1', planId: 'pl1', date: '2026-03-01', title: 'GR | March 1' }],
      schedule: { pl1: { Vocals: ['Hannah Williams'] } },
    },
  };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ url: u, method });
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'wvaughan@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes([allowAdmin()]);
    if (u.startsWith('https://proj.test/rest/v1/service_types')) return jsonRes(FOLDERS);
    if (u.startsWith('https://proj.test/rest/v1/schedules')) {
      if (method === 'GET') return jsonRes([row]);
      if (method === 'PATCH') return new Response(null, { status: 204 });
    }
    if (u.startsWith('https://pco.test')) return jsonRes({ data: [] });
    return jsonRes({ error: 'not found' }, 404);
  };
  const req = new Request('https://proj.test/functions/v1/push-pco', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId: GREER, month: '2026-03' }),
  });
  const res = await handlePushPco(req, {
    fetchImpl,
    env: ENV,
    now: () => Date.parse('2026-12-26T15:00:52Z'),
  });
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'past_month');
  assert.equal(body.message, PAST_MONTH_MESSAGE);
  assert.equal(calls.filter((c) => /pco\.test/.test(c.url)).length, 0, 'no Planning Center call for a past month');
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0, 'saved push marker is not changed');
  assert.equal(calls.filter((c) => /rest\/v1\/schedules/.test(c.url)).length, 0, 'proposal is not read or changed');

  // Same month in 2027 is not blocked by the month guard (it gets past the
  // month check and reaches the proposal, which is missing in this mock).
  const calls2027 = [];
  const fetchImpl2027 = async (url, init = {}) => {
    const u = String(url);
    calls2027.push({ url: u, method: String(init.method || 'GET').toUpperCase() });
    if (u.startsWith('https://proj.test/auth/v1/user')) return jsonRes({ email: 'wvaughan@example.com' });
    if (u.startsWith('https://proj.test/rest/v1/allowlist')) return jsonRes([allowAdmin()]);
    if (u.startsWith('https://proj.test/rest/v1/service_types')) return jsonRes(FOLDERS);
    if (u.startsWith('https://proj.test/rest/v1/schedules')) return jsonRes([]);
    return jsonRes({ data: [] });
  };
  const req2027 = new Request('https://proj.test/functions/v1/push-pco', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId: GREER, month: '2027-03' }),
  });
  const res2027 = await handlePushPco(req2027, {
    fetchImpl: fetchImpl2027,
    env: ENV,
    now: () => Date.parse('2026-12-26T15:00:52Z'),
  });
  const body2027 = await res2027.json();
  assert.equal(body2027.code, 'no_proposal', 'March 2027 gets past the past-month check');
});

test('page: month picker shows the month in words, warns for past months, and Push to PCO refuses past months', () => {
  const app = read('js/app.js');
  // Default month on open is the next upcoming month, not the current month.
  assert.match(app, /import \{[^}]*defaultScheduleMonth[^}]*\} from '\.\.\/engine\/dates\.js';/);
  assert.match(app, /state\.month = defaultScheduleMonth\(\);/);
  assert.ok(!/state\.month = currentMonth\(\)/.test(app), 'the page no longer opens on the current month');
  // Month picker stays a native month input, with the plain month and year next to it.
  assert.match(app, /<input type="month" id="monthInput" value="\$\{esc\(state\.month\)\}" min="\$\{esc\(minMonth\)\}" data-change="schedule-month" aria-label="Month">/);
  assert.match(app, /id="monthChosen" aria-live="polite">\$\{esc\(chosen\)\}<\/strong>/);
  assert.match(app, /const chosen = monthLabel\(state\.month\);/);
  assert.match(app, /const pastWarning = monthPastWarning\(state\.month\);/);
  assert.match(app, /id="monthPastWarning" role="status"/);
  // Push button area tells the leader that a past month cannot be pushed.
  assert.match(app, /!pushMonthGuard\(state\.month\)\.allowed \? `<p class="hint"[^>]*>\$\{esc\(PUSH_PAST_MONTH_MESSAGE\)\}<\/p>`/);
  // Push handler refuses a past month before saving edits or calling the function.
  const handlerStart = app.indexOf("if (action === 'push-pco')");
  assert.ok(handlerStart > 0);
  const handler = app.slice(handlerStart, app.indexOf('// Rules', handlerStart));
  assert.match(handler, /const monthGuard = pushMonthGuard\(state\.month\);/);
  assert.match(handler, /if \(!monthGuard\.allowed\) \{\n\s+toast\(monthGuard\.message, 'bad'\);\n\s+return;\n\s+\}/);
  assert.ok(handler.indexOf('pushMonthGuard(state.month)') < handler.indexOf('if (s.dirty)'), 'past month is refused before any save');
  assert.ok(handler.indexOf('pushMonthGuard(state.month)') < handler.indexOf('callPushFunction('), 'past month is refused before the function call');
  // Run and delete behavior are unchanged.
  assert.match(app, /data-action="run-schedule"/);
  assert.match(app, /data-action="delete-proposal"[^>]*>Delete proposal<\/button>/);
  assert.match(app, /if \(!confirm\('Delete this proposal\?'\)\) return;/);
  assert.match(app, /await state\.api\.delete\('schedules'/);
  assert.ok(app.indexOf('if (change === \'schedule-month\')') < app.indexOf("if (change === 'show-av')"));
  // Month change still reloads the schedule for the new month.
  const change = app.slice(app.indexOf("if (change === 'schedule-month')"), app.indexOf("if (change === 'show-av')"));
  assert.match(change, /state\.month = v;/);
  assert.match(change, /await loadSchedule\(\);/);
});

test('standalone push function carries the past-month guard and the docs describe it', () => {
  const standalone = read('supabase/functions/push-pco/standalone.ts');
  assert.match(standalone, /function isPastMonth\(month, nowMs, timeZone = 'America\/New_York'\)/);
  assert.match(standalone, /You can't push a past month\. Check the year\./);
  assert.match(standalone, /code: 'past_month'|fail\('past_month', PAST_MONTH\)/);
  assert.ok(!/^import\s/m.test(standalone) && !/^export\s/m.test(standalone));

  const readme = read('README.md');
  assert.match(readme, /can't push a past month\. Check the year\./);
  assert.match(readme, /March 2027/);
  const setup = read('SETUP.md');
  assert.match(setup, /can't push a past month\. Check the year\./);
  assert.match(setup, /March 2027/);
});
