// month-plans Edge Function core (plain JS so Node tests can run it with a
// mocked fetch). The caller's sign-in token is checked, the allowlist is read
// with the service role key, the month's Planning Center plans are read
// read-only, saved to schedule_plans, and returned to the page.
//
// Secrets: PCO_CLIENT_ID, PCO_CLIENT_SECRET, SUPABASE_URL,
// SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY. No secret is ever returned.

import { buildPlanRecord, plansForMonthRecords, localDate } from './plan-mapping.js';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const FAILED = 'Could not load the latest plans from Planning Center.';
const NOT_SETUP = 'Loading plans from Planning Center is not set up yet. Ask your admin to check setup.';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// detail is a short, non-secret code (for logs and the small page hint) so we
// can tell which call failed without exposing any secret.
function fail(code, message, status = 200, detail = '') {
  return json(detail ? { ok: false, code, message, detail } : { ok: false, code, message }, status);
}

// Read access is enough: active allowlist row, admin or folder in the list.
export function canViewFolder(allow, folderId) {
  if (!allow || !allow.active) return false;
  if (allow.is_admin) return true;
  const ids = Array.isArray(allow.folders) ? allow.folders : [];
  return ids.includes(folderId);
}

function base64(text) {
  if (typeof btoa === 'function') return btoa(text);
  return Buffer.from(text, 'utf8').toString('base64');
}

// Planning Center people cache, kept for the lifetime of the function instance.
// Repeat calls skip GET /people for about 10 minutes.
const PEOPLE_TTL_MS = 10 * 60 * 1000;
const peopleCache = new Map();

export function resetPeopleCache() {
  peopleCache.clear();
}

// Planning Center accepts Basic auth with the client id and secret directly
// (the same header scripts/pco.mjs sends). No token endpoint request is made.
function pcoAuthHeader(env) {
  const id = String(env.PCO_CLIENT_ID || '').trim();
  const secret = String(env.PCO_CLIENT_SECRET || '').trim();
  return 'Basic ' + base64(`${id}:${secret}`);
}

function pcoBase(env) {
  return String(env.PCO_API_BASE || 'https://api.planningcenteronline.com/services/v2').replace(/\/+$/, '');
}

// Run async work over a list with at most `limit` tasks in progress. Results
// come back in the same order as the input.
async function mapWithConcurrency(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  let next = 0;
  const workers = [];
  const count = Math.max(1, Math.min(Number(limit) || 1, list.length));
  for (let i = 0; i < count; i++) {
    workers.push(
      (async () => {
        while (true) {
          const idx = next++;
          if (idx >= list.length) return;
          out[idx] = await fn(list[idx], idx);
        }
      })()
    );
  }
  await Promise.all(workers);
  return out;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function parseMonth(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || '').trim());
  if (!m) throw new Error('bad month');
  const mm = Number(m[2]);
  if (mm < 1 || mm > 12) throw new Error('bad month');
  return { year: Number(m[1]), month: mm };
}

function monthEnd(month) {
  const { year, month: mm } = parseMonth(month);
  const last = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  return `${month}-${pad2(last)}`;
}

function prevMonth(month) {
  const { year, month: mm } = parseMonth(month);
  const d = new Date(Date.UTC(year, mm - 2, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

const PCO_ATTEMPTS = 3;
const PCO_RETRY_BASE_MS = 250;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePco({ env, fetchImpl, now, retryBaseMs = PCO_RETRY_BASE_MS }) {
  const authHeader = pcoAuthHeader(env);

  // Planning Center rate-limits bursts with 429. Wait a little and try again
  // (also on 5xx) before giving up; a failed call is never saved as empty data.
  async function get(path) {
    const headers = { Authorization: authHeader, Accept: 'application/json', 'User-Agent': 'worship-scheduler' };
    let lastStatus = 0;
    for (let attempt = 0; attempt < PCO_ATTEMPTS; attempt++) {
      let res;
      try {
        res = await fetchImpl(pcoBase(env) + path, { headers });
      } catch (e) {
        lastStatus = 0;
        if (attempt < PCO_ATTEMPTS - 1) {
          await wait(retryBaseMs * (attempt + 1));
          continue;
        }
        throw e;
      }
      if (res.ok) return res.json();
      lastStatus = res.status;
      console.error('month-plans: PCO request failed', res.status, path);
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < PCO_ATTEMPTS - 1) {
        await wait(retryBaseMs * (attempt + 1));
        continue;
      }
      const err = new Error(`PCO request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    const err = new Error(`PCO request failed (${lastStatus})`);
    err.status = lastStatus;
    throw err;
  }

  async function getAll(path, options = {}) {
    const perPage = 100;
    const out = [];
    for (let offset = 0; offset < 5000; offset += perPage) {
      const sep = path.includes('?') ? '&' : '?';
      const body = await get(`${path}${sep}per_page=${perPage}&offset=${offset}`);
      const rows = body.data || [];
      out.push(...rows);
      let stop = rows.length < perPage;
      if (options.map) {
        for (const row of rows) {
          options.map(row);
          if (options.stop && options.stop()) {
            stop = true;
            break;
          }
        }
      }
      if (stop) break;
    }
    return out;
  }

  async function allPeople() {
    const cacheKey = `${pcoBase(env)}|${String(env.PCO_CLIENT_ID || '').trim()}`;
    const nowMs = now();
    const cached = peopleCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) return cached.rows;
    const rows = await getAll('/people');
    const mapped = rows
      .map((p) => ({
        id: String(p.id),
        fullName: (p.attributes && String(p.attributes.full_name || '').replace(/\s+/g, ' ').trim()) || '',
      }))
      .filter((p) => p.fullName);
    peopleCache.set(cacheKey, { rows: mapped, expiresAt: nowMs + PEOPLE_TTL_MS });
    return mapped;
  }

  async function plansWindow(serviceTypeId, afterISO, stopDate) {
    const out = [];
    const path = `/service_types/${encodeURIComponent(serviceTypeId)}/plans?filter=after&after=${encodeURIComponent(afterISO)}&order=sort_date`;
    await getAll(path, {
      map: (p) => {
        const a = p.attributes || {};
        out.push({
          id: String(p.id),
          date: localDate(a.sort_date),
          sortDate: a.sort_date || '',
          title: a.title || '',
        });
      },
      stop: () => {
        const last = out[out.length - 1];
        return !!last && last.date > stopDate;
      },
    });
    return out.filter((p) => p.date && p.date <= stopDate).sort((a, b) => a.date.localeCompare(b.date));
  }

  async function getFirst(paths) {
    let lastError = null;
    for (const path of paths) {
      try {
        return await getAll(path);
      } catch (e) {
        // try the next path
        lastError = e;
      }
    }
    throw lastError || new Error('PCO request failed');
  }

  async function planTimes(serviceTypeId, planId) {
    const paths = [
      `/plans/${encodeURIComponent(planId)}/plan_times`,
      `/service_types/${encodeURIComponent(serviceTypeId)}/plans/${encodeURIComponent(planId)}/plan_times`,
    ];
    const rows = await getFirst(paths);
    return rows
      .map((t) => t.attributes || t)
      .filter((a) => a.starts_at)
      .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
      .map((a) => ({
        startsAt: new Date(a.starts_at).toISOString(),
        endsAt: a.ends_at ? new Date(a.ends_at).toISOString() : null,
        timeType: a.time_type || 'service',
        name: a.name || '',
      }));
  }

  async function teamMembers(serviceTypeId, planId) {
    const paths = [
      `/service_types/${encodeURIComponent(serviceTypeId)}/plans/${encodeURIComponent(planId)}/team_members`,
      `/plans/${encodeURIComponent(planId)}/team_members`,
    ];
    return getFirst(paths);
  }

  return { allPeople, plansWindow, planTimes, teamMembers };
}

const DETAIL_CONCURRENCY = 4;

export async function handleMonthPlans(req, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const env = deps.env || {};
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return fail('failed', FAILED);

  const supabaseUrl = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY || '';
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';

  const auth = req.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!token) return fail('unauthorized', 'Please sign in again.', 401);

  // 1. Verify the caller's sign-in token.
  let user = null;
  try {
    const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    });
    if (userRes.ok) user = await userRes.json();
  } catch (e) {
    user = null;
  }
  const email = String((user && user.email) || '').toLowerCase();
  if (!email) return fail('unauthorized', 'Please sign in again.', 401);

  const adminHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };

  // 2. Check the allowlist (service role, server side only).
  let allow = null;
  try {
    const alRes = await fetchImpl(
      `${supabaseUrl}/rest/v1/allowlist?email=eq.${encodeURIComponent(email)}&active=eq.true&select=*`,
      { headers: adminHeaders }
    );
    const rows = alRes.ok ? await alRes.json() : [];
    allow = Array.isArray(rows) ? rows[0] : null;
  } catch (e) {
    allow = null;
  }
  if (!allow || !allow.active) return fail('forbidden', 'You do not have access to this folder.', 403);

  let body = {};
  try {
    body = await req.json();
  } catch (e) {
    body = {};
  }
  const folderId = String(body.folderId || '').trim();
  const month = String(body.month || '').trim();
  if (!folderId || !/^\d{4}-\d{2}$/.test(month)) return fail('failed', FAILED);
  if (!canViewFolder(allow, folderId)) return fail('forbidden', 'You do not have access to this folder.', 403);

  if (!String(env.PCO_CLIENT_ID || '').trim() || !String(env.PCO_CLIENT_SECRET || '').trim()) {
    console.error('month-plans: PCO secrets missing');
    return fail('not_set_up', NOT_SETUP);
  }

  const retryBaseMs = deps.retryBaseMs == null ? PCO_RETRY_BASE_MS : Number(deps.retryBaseMs);

  try {
    const pco = makePco({ env, fetchImpl, now, retryBaseMs });

    // Same window as sync.mjs: start at the previous month, stop at month end,
    // then keep only the target month. People and the plan list are independent.
    const afterISO = `${prevMonth(month)}-01T00:00:00Z`;
    const stop = monthEnd(month);
    const [allPeople, plans] = await Promise.all([pco.allPeople(), pco.plansWindow(folderId, afterISO, stop)]);
    const personNameById = new Map(allPeople.map((p) => [p.id, p.fullName]));

    // Plan details run in parallel with a small cap; results stay in date order.
    const records = await mapWithConcurrency(plans, DETAIL_CONCURRENCY, async (plan) => {
      const [times, rows] = await Promise.all([
        pco.planTimes(folderId, plan.id),
        pco.teamMembers(folderId, plan.id),
      ]);
      const built = buildPlanRecord({
        id: plan.id,
        date: plan.date,
        title: plan.title,
        times,
        memberRows: rows,
        personNameById,
        skipDeclinedShadow: true,
      });
      return built.record;
    });
    const monthPlans = plansForMonthRecords(records, month);
    const syncedAt = new Date(now()).toISOString();

    // Upsert even when empty, so the page can say "no plans" without refetching.
    const upRes = await fetchImpl(`${supabaseUrl}/rest/v1/schedule_plans?on_conflict=folder_id,month`, {
      method: 'POST',
      headers: { ...adminHeaders, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ folder_id: folderId, month, plans: monthPlans, synced_at: syncedAt }]),
    });
    if (!upRes.ok) {
      console.error('month-plans: save failed', upRes.status, await upRes.text().catch(() => ''));
      return fail('failed', FAILED, 200, `save_${upRes.status}`);
    }

    return json({ ok: true, plans: monthPlans, synced_at: syncedAt });
  } catch (e) {
    const status = Number(e && e.status) || 0;
    console.error('month-plans: failed', status || 'error', e && e.message);
    if (status === 429) return fail('rate_limited', FAILED, 200, 'pco_429');
    return fail('failed', FAILED, 200, status ? `pco_${status}` : 'pco_failed');
  }
}
