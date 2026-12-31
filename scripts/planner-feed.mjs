// Builds the live data feed for Will's personal planner page
// (https://wvaughansc.github.io/planner/). Read-only toward every source:
// Google Calendar (secret iCal addresses), Notion (tasks) and Planning Center
// (Greer 9am & 11am Service plans). Writes one row per source to the
// planner_feed table in Supabase, where the planner page reads it.
//
// Run: node scripts/planner-feed.mjs
// GitHub Actions secrets (repo wvaughansc/worship-scheduler):
//   PCO_CLIENT_ID, PCO_CLIENT_SECRET   (already used by the scheduler sync)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (already used by the scheduler sync)
//   GCAL_ICS_URLS   one secret iCal address per line (1 to 3 lines)
//   NOTION_TOKEN    a Notion internal integration token that can read the Tasks db
// No secret is ever printed or sent anywhere except to its own service.

const PCO_BASE = 'https://api.planningcenteronline.com/services/v2';
const PCO_SERVICE_TYPE = '1620967'; // Greer 9am & 11am Service
const NOTION_TASKS_DB = '35499770-df84-807d-94b8-e55757e298ac';
const NOTION_TASKS_DS = '35499770-df84-800c-a737-000b2a9d93ba';
const TZ = 'America/New_York';
const DAYS_BACK = 14;
const DAYS_AHEAD = 120;

/* ---------- date helpers (wall-clock dates in America/New_York) ---------- */
const partsFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function localParts(ms) {
  const p = {};
  for (const x of partsFmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { date: p.year + '-' + p.month + '-' + p.day, time: p.hour + ':' + p.minute, hour: Number(p.hour), minute: Number(p.minute) };
}
function todayLocal() { return localParts(Date.now()).date; }
function addDaysISO(iso, n) {
  const a = iso.split('-').map(Number);
  return new Date(Date.UTC(a[0], a[1] - 1, a[2] + n)).toISOString().slice(0, 10);
}
function dow(iso) { const a = iso.split('-').map(Number); return new Date(Date.UTC(a[0], a[1] - 1, a[2])).getUTCDay(); }
const BYDAY_NUM = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/* ---------- iCal (ICS) parsing ---------- */
function unfold(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');
}
function unescapeText(s) {
  return String(s || '').replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();
}
function stripHtml(s) {
  return unescapeText(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
function parseIcsDate(value) {
  const v = String(value || '').trim();
  let m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(v);
  if (m) {
    const ymd = m[1] + '-' + m[2] + '-' + m[3], hm = m[4] + ':' + m[5];
    if (m[7]) {
      const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      const lp = localParts(ms);
      return { date: lp.date, time: lp.time, allDay: false };
    }
    return { date: ymd, time: hm, allDay: false };
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m) return { date: m[1] + '-' + m[2] + '-' + m[3], time: '', allDay: true };
  return null;
}
function parseRRule(line) {
  const out = {};
  const idx = line.indexOf(':');
  const rule = idx >= 0 ? line.slice(idx + 1) : '';
  for (const part of rule.split(';')) {
    const kv = part.split('=');
    if (kv[0] && kv[1]) out[kv[0].toUpperCase()] = kv[1];
  }
  return out;
}

function parseVevent(block) {
  const ev = { exdates: [] };
  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const left = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const name = left.split(';')[0].toUpperCase();
    if (name === 'BEGIN' || name === 'END') continue;
    if (name === 'EXDATE') {
      for (const part of value.split(',')) {
        const d = parseIcsDate(part);
        if (d) ev.exdates.push(d.date + (d.time ? 'T' + d.time : ''));
      }
      continue;
    }
    if (name === 'RRULE') { ev.rrule = parseRRule(line); continue; }
    if (name === 'DTSTART') { ev.start = parseIcsDate(value); continue; }
    if (name === 'DTEND') { ev.end = parseIcsDate(value); continue; }
    if (name === 'SUMMARY') { ev.summary = unescapeText(value); continue; }
    if (name === 'LOCATION') { ev.location = unescapeText(value); continue; }
    if (name === 'DESCRIPTION') { ev.description = stripHtml(value); continue; }
    if (name === 'UID') { ev.uid = value.trim(); continue; }
    if (name === 'STATUS') { ev.status = value.trim().toUpperCase(); continue; }
    if (name === 'RECURRENCE-ID') { ev.recurrenceId = parseIcsDate(value); continue; }
  }
  return ev;
}

function expandDates(ev, fromISO, toISO) {
  const out = [];
  const start = ev.start;
  if (!start) return out;
  const r = ev.rrule;
  if (!r) return start.date >= fromISO && start.date <= toISO ? [start.date] : [];
  const interval = Math.max(1, Number(r.INTERVAL) || 1);
  let count = r.COUNT ? Number(r.COUNT) : Infinity;
  let untilISO = '';
  if (r.UNTIL) {
    const u = parseIcsDate(String(r.UNTIL));
    if (u) untilISO = u.date;
  }
  const hardEnd = untilISO && untilISO < toISO ? untilISO : toISO;
  const f = (r.FREQ || '').toUpperCase();
  const byday = r.BYDAY ? r.BYDAY.split(',').map(function (s) { return s.trim().toUpperCase(); }) : [];
  let guard = 0;
  let cur = start.date;
  if (f === 'WEEKLY') {
    const days = byday.length ? byday.map(function (s) { return BYDAY_NUM[s.slice(-2)]; }).filter(function (n) { return n != null; }) : [dow(start.date)];
    if (!days.length) days.push(dow(start.date));
    let weekStart = addDaysISO(cur, -dow(cur));
    while (guard++ < 1500) {
      const week = [0, 1, 2, 3, 4, 5, 6].map(function (i) { return addDaysISO(weekStart, i); });
      for (const d of week) {
        if (d < start.date) continue;
        if (days.indexOf(dow(d)) === -1) continue;
        if (count <= 0) break;
        count--;
        if (d <= hardEnd) out.push(d);
      }
      if (count <= 0 || weekStart > hardEnd) break;
      weekStart = addDaysISO(weekStart, 7 * interval);
    }
  } else if (f === 'DAILY') {
    while (guard++ < 1500 && count > 0) {
      if (cur > hardEnd) break;
      if (cur >= fromISO) out.push(cur);
      count--;
      cur = addDaysISO(cur, interval);
    }
    return out.filter(function (d) { return d >= fromISO && d <= hardEnd; });
  } else if (f === 'MONTHLY' || f === 'YEARLY') {
    const stepMonths = f === 'YEARLY' ? 12 * interval : interval;
    let a = start.date.split('-').map(Number);
    let y = a[0], m = a[1], dayOfMonth = a[2];
    while (guard++ < 600 && count > 0) {
      const monthIdx = (y * 12 + (m - 1)) + stepMonths;
      y = Math.floor(monthIdx / 12); m = (monthIdx % 12) + 1;
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const dd = Math.min(dayOfMonth, lastDay);
      cur = y + '-' + String(m).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
      if (cur > hardEnd) break;
      if (cur >= fromISO) out.push(cur);
      count--;
    }
    return out.filter(function (x) { return x >= fromISO && x <= hardEnd; });
  } else {
    return start.date >= fromISO && start.date <= toISO ? [start.date] : [];
  }
  return out.filter(function (d) { return d >= fromISO && d <= hardEnd; });
}

// Turn an ICS file into planner events: [{ id, title, date, time, note, area }]
export function icsToEvents(text, opts) {
  opts = opts || {};
  const today = opts.today || todayLocal();
  const fromISO = opts.from || addDaysISO(today, -DAYS_BACK);
  const toISO = opts.to || addDaysISO(today, DAYS_AHEAD);
  const lines = unfold(text);
  const blocks = [];
  let cur = null;
  for (const line of lines.split('\n')) {
    const t = line.trim();
    if (t === 'BEGIN:VEVENT') { cur = []; continue; }
    if (t === 'END:VEVENT') { if (cur) blocks.push(cur.join('\n')); cur = null; continue; }
    if (cur) cur.push(line);
  }
  const parsed = blocks.map(parseVevent);
  const overridden = new Set();
  for (const ev of parsed) if (ev.recurrenceId && ev.uid) overridden.add(ev.uid + '|' + ev.recurrenceId.date);
  const seen = new Set();
  const out = [];
  function add(ev, date) {
    if (ev.status === 'CANCELLED') return;
    if (!ev.summary) return;
    const time = ev.start && !ev.start.allDay ? ev.start.time : '';
    const key = (ev.uid || ev.summary) + '|' + date + '|' + time;
    if (seen.has(key)) return;
    seen.add(key);
    const noteParts = [];
    if (ev.location) noteParts.push(ev.location);
    if (ev.description && ev.description !== ev.location) noteParts.push(ev.description);
    const note = noteParts.join(' \u00b7 ').slice(0, 200);
    out.push({ id: hash(key), title: ev.summary.slice(0, 90), date: date, time: time, note: note, area: guessArea(ev.summary) });
  }
  for (const ev of parsed) {
    if (!ev.start) continue;
    const r = ev.rrule;
    const isOverride = !!ev.recurrenceId;
    const dates = isOverride ? [ev.start.date] : expandDates(ev, fromISO, toISO);
    for (const d of dates) {
      if (d < fromISO || d > toISO) continue;
      if (r) {
        const exKey = d + (ev.start.time ? 'T' + ev.start.time : '');
        if (ev.exdates && ev.exdates.indexOf(exKey) !== -1) continue;
        if (ev.uid && overridden.has(ev.uid + '|' + d)) continue;
      }
      add(ev, d);
    }
  }
  return out.sort(function (a, b) { return a.date === b.date ? (a.time < b.time ? -1 : a.time > b.time ? 1 : 0) : a.date < b.date ? -1 : 1; });
}

function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
function guessArea(title) {
  const t = String(title || '');
  if (/worship|practice|rehearsal|set release|staff meeting|teaching capture|av\/worship|worship leader|greer staff/i.test(t)) return 'worship';
  if (/birthday|playdate|date night|dentist|haircut|smt|school|class|exam|park|dinner|party|flea|payday/i.test(t)) return 'family';
  return 'personal';
}

/* ---------- Google Calendar (secret iCal addresses) ---------- */
async function fetchGoogle(env) {
  const urls = String(env.GCAL_ICS_URLS || env.GCAL_ICS_URL || '').split(/[\s,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (!urls.length) return { ok: false, error: 'setup_needed' };
  const merged = new Map();
  for (const url of urls) {
    const res = await fetch(url, { redirect: 'follow', headers: { Accept: 'text/calendar,*/*' } });
    if (!res.ok) throw new Error('gcal_http_' + res.status);
    const text = await res.text();
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('gcal_bad_body');
    for (const ev of icsToEvents(text)) {
      const k = ev.title.toLowerCase() + '|' + ev.date + '|' + ev.time;
      if (!merged.has(k)) merged.set(k, ev);
    }
  }
  const events = Array.from(merged.values()).sort(function (a, b) { return a.date === b.date ? (a.time < b.time ? -1 : a.time > b.time ? 1 : 0) : a.date < b.date ? -1 : 1; });
  return { ok: true, payload: { events: events, sources: urls.length } };
}

/* ---------- Notion tasks (read-only) ---------- */
function plainTitle(prop) {
  if (!prop || !Array.isArray(prop.title)) return '';
  return prop.title.map(function (t) { return t.plain_text || ''; }).join('').trim();
}
async function fetchNotionQuery(token, body) {
  const headers = { Authorization: 'Bearer ' + token, 'Notion-Version': '2025-09-03', 'Content-Type': 'application/json' };
  const init = { method: 'POST', headers: headers, body: JSON.stringify(body) };
  let res = await fetch('https://api.notion.com/v1/data_sources/' + NOTION_TASKS_DS + '/query', init);
  if (res.status === 404 || res.status === 400) {
    res = await fetch('https://api.notion.com/v1/databases/' + NOTION_TASKS_DB + '/query', init);
  }
  return res;
}
async function fetchNotionTasks(env) {
  const token = String(env.NOTION_TOKEN || '').trim();
  if (!token) return { ok: false, error: 'setup_needed' };
  const tasks = [];
  let cursor = null;
  for (let page = 0; page < 4; page++) {
    const body = {
      filter: { property: 'Status', status: { does_not_equal: 'Done' } },
      sorts: [{ property: 'Due Date', direction: 'ascending' }],
      page_size: 100,
    };
    if (cursor) body.start_cursor = cursor;
    const res = await fetchNotionQuery(token, body);
    if (!res.ok) throw new Error('notion_http_' + res.status);
    const data = await res.json();
    for (const row of data.results || []) {
      const p = row.properties || {};
      if (row.archived || row.in_trash) continue;
      const text = plainTitle(p.Tasks || p.Name || p.Title);
      if (!text) continue;
      const dueRaw = p['Due Date'] && p['Due Date'].date && p['Due Date'].date.start ? String(p['Due Date'].date.start) : '';
      tasks.push({
        id: String(row.id || '').replace(/-/g, ''),
        text: text.slice(0, 120),
        due: /^\d{4}-\d{2}-\d{2}/.test(dueRaw) ? dueRaw.slice(0, 10) : '',
        area: (p.Area && p.Area.select && p.Area.select.name) || '',
        priority: (p.Priority && p.Priority.select && p.Priority.select.name) || '',
        url: row.url || '',
      });
    }
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return { ok: true, payload: { tasks: tasks } };
}

/* ---------- Planning Center plans (read-only) ---------- */
function pcoAuth(env) { return 'Basic ' + Buffer.from(env.PCO_CLIENT_ID + ':' + env.PCO_CLIENT_SECRET).toString('base64'); }
async function pcoGet(env, path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(PCO_BASE + path, { headers: { Authorization: pcoAuth(env), Accept: 'application/json', 'User-Agent': 'worship-scheduler' } });
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 2) { await new Promise(function (r) { setTimeout(r, 300 * (attempt + 1)); }); continue; }
    throw new Error('pco_http_' + res.status);
  }
  throw new Error('pco_failed');
}
async function fetchPco(env) {
  if (!String(env.PCO_CLIENT_ID || '').trim() || !String(env.PCO_CLIENT_SECRET || '').trim()) return { ok: false, error: 'setup_needed' };
  const today = todayLocal();
  const list = await pcoGet(env, '/service_types/' + PCO_SERVICE_TYPE + '/plans?filter=future&order=sort_date&per_page=12');
  const plans = [];
  for (const row of (list.data || []).slice(0, 10)) {
    const a = row.attributes || {};
    const date = localParts(Date.parse(a.sort_date)).date;
    if (!date || date < today) continue;
    const plan = { id: String(row.id), date: date, title: String(a.title || '').slice(0, 90), times: [], songs: [] };
    try {
      const times = await pcoGet(env, '/service_types/' + PCO_SERVICE_TYPE + '/plans/' + row.id + '/plan_times?per_page=20');
      plan.times = (times.data || []).map(function (t) { return t.attributes || {}; }).filter(function (t) { return t.starts_at; }).map(function (t) {
        return { startsAt: new Date(t.starts_at).toISOString(), endsAt: t.ends_at ? new Date(t.ends_at).toISOString() : null, name: t.name || '', timeType: t.time_type || 'service' };
      });
    } catch (e) { /* times are optional */ }
    try {
      const items = await pcoGet(env, '/service_types/' + PCO_SERVICE_TYPE + '/plans/' + row.id + '/items?per_page=100&include=song');
      const included = new Map((items.included || []).map(function (x) { return [String(x.id), x]; }));
      const seen = new Set();
      for (const it of items.data || []) {
        const at = it.attributes || {};
        if (at.item_type !== 'song') continue;
        let title = '';
        const rel = it.relationships && it.relationships.song && it.relationships.song.data;
        if (rel && included.has(String(rel.id))) {
          const s = included.get(String(rel.id));
          title = (s.attributes && s.attributes.title) || '';
        }
        if (!title) title = at.title || '';
        title = String(title).replace(/\s+/g, ' ').trim();
        if (!title) continue;
        const key = title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        plan.songs.push(title.slice(0, 90));
      }
    } catch (e) { /* songs are optional */ }
    plans.push(plan);
  }
  return { ok: true, payload: { plans: plans } };
}

/* ---------- Supabase write ---------- */
async function sb(env, path, init) {
  init = init || {};
  const key = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const headers = Object.assign({ apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, init.headers || {});
  const res = await fetch(String(env.SUPABASE_URL || '').replace(/\/+$/, '') + '/rest/v1/' + path, Object.assign({}, init, { headers: headers }));
  if (!res.ok) throw new Error('supabase_http_' + res.status);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
async function saveRow(env, kind, result) {
  let payload = result.payload || null;
  const existing = await sb(env, 'planner_feed?kind=eq.' + kind + '&select=payload').catch(function () { return null; });
  const oldPayload = Array.isArray(existing) && existing[0] ? existing[0].payload : null;
  // Keep the last good data when a refresh fails, so the page never goes blank.
  if (!result.ok) payload = oldPayload;
  await sb(env, 'planner_feed?on_conflict=kind', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{ kind: kind, payload: payload, fetched_at: new Date().toISOString(), ok: !!result.ok, error: result.ok ? null : String(result.error || 'failed'), updated_at: new Date().toISOString() }]),
  });
}

export async function run(env) {
  const jobs = [
    ['gcal', function () { return fetchGoogle(env); }],
    ['notion_tasks', function () { return fetchNotionTasks(env); }],
    ['pco', function () { return fetchPco(env); }],
  ];
  for (const job of jobs) {
    const kind = job[0];
    let result;
    try {
      result = await job[1]();
    } catch (e) {
      result = { ok: false, error: String((e && e.message) || e).slice(0, 80) };
    }
    try {
      await saveRow(env, kind, result);
      const n = result.payload ? (result.payload.events || result.payload.tasks || result.payload.plans || []).length : 0;
      console.log('planner-feed: ' + kind + ' ' + (result.ok ? 'ok (' + n + ')' : 'FAILED ' + result.error));
    } catch (e) {
      console.error('planner-feed: ' + kind + ' save failed', String((e && e.message) || e));
    }
  }
}

if (process.argv[1] && /planner-feed\.mjs$/.test(process.argv[1])) {
  run(process.env).then(function () { process.exit(0); }).catch(function (e) { console.error('planner-feed: fatal', e); process.exit(1); });
}
