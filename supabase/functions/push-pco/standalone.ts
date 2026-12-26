// push-pco Edge Function core (plain JS so Node tests can run it with a
// mocked fetch). This is the ONLY code in the app that writes to Planning
// Center. It adds the saved proposal's people to their positions on the
// matching Planning Center plans with a prepared notification. It never sends
// scheduling emails, and it never touches plans, times or anything else.
//
// Secrets: PCO_CLIENT_ID, PCO_CLIENT_SECRET (same values as month-plans),
// SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY. No secret is ever
// returned.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const FAILED = 'Could not push the proposal to Planning Center. Try again in a minute.';
const NOT_SETUP = 'Pushing to Planning Center is not set up yet. Ask your admin to check setup.';
const FORBIDDEN = 'Only an editor for this folder can push it to Planning Center.';
const WRONG_CAMPUS = 'Only your home campus can be pushed to Planning Center. Enter other campuses in Planning Center by hand.';
const NO_PROPOSAL = 'There is no saved proposal for this month.';
const EMPTY = 'This proposal has no people to push.';
const WRITE_REFUSED = 'Planning Center did not allow the change. Ask your admin to check the Planning Center connection.';
const PAST_MONTH = "You can't push a past month. Check the year.";
const NOTHING_TO_UNDO = 'There is nothing to undo for this proposal.';
const UNDO_FAILED = 'Could not undo the push. Try again in a minute.';

const PCO_ATTEMPTS = 3;
const PCO_RETRY_BASE_MS = 250;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function fail(code, message, status = 200, detail = '') {
  return json(detail ? { ok: false, code, message, detail } : { ok: false, code, message }, status);
}

function collapse(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function base64(text) {
  if (typeof btoa === 'function') return btoa(text);
  return Buffer.from(text, 'utf8').toString('base64');
}

function pcoAuthHeader(env) {
  const id = String(env.PCO_CLIENT_ID || '').trim();
  const secret = String(env.PCO_CLIENT_SECRET || '').trim();
  return 'Basic ' + base64(`${id}:${secret}`);
}

function pcoBase(env) {
  return String(env.PCO_API_BASE || 'https://api.planningcenteronline.com/services/v2').replace(/\/+$/, '');
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Campus name for a folder row: the admin override, then the Planning Center
// campus, then the top folder path segment, then the service type name prefix.
// Same rule as the page helper so both sides agree on the home campus.
function campusLabel(folder) {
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

// Same editor rule as the app and run-schedule: active editor, admin or home folder.
function canEditFolder(allow, folderId, folders) {
  if (!allow || !allow.active) return false;
  if (allow.role !== 'editor') return false;
  if (allow.is_admin) return true;
  const ids = Array.isArray(allow.folders) ? allow.folders : [];
  if (!ids.includes(folderId)) return false;
  const allowed = (Array.isArray(folders) ? folders : []).filter((f) => f && ids.includes(f.id));
  const home = allow.home_folder && ids.includes(allow.home_folder)
    ? allow.home_folder
    : (((allowed.find((f) => f.enabled) || allowed[0]) || {}).id || '');
  return home === folderId;
}

// Current YYYY-MM month in the church time zone (America/New_York).
function currentMonthInTz(nowMs, timeZone = 'America/New_York') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date(nowMs));
  return `${parts.find((p) => p.type === 'year').value}-${parts.find((p) => p.type === 'month').value}`;
}

// True when a YYYY-MM month is before the current month in the church time
// zone. Past months cannot be pushed. Same rule as the page helper.
function isPastMonth(month, nowMs, timeZone = 'America/New_York') {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return false;
  return String(month) < currentMonthInTz(nowMs, timeZone);
}

// Only the home campus can be pushed. The home campus comes from the leader's
// home folder (or first enabled visible folder), compared with the target folder.
function pushGuard(allow, folderId, folders) {
  const list = Array.isArray(folders) ? folders : [];
  if (!allow || !allow.active || allow.role !== 'editor') {
    return { allowed: false, code: 'forbidden', message: FORBIDDEN, campus: '' };
  }
  if (!canEditFolder(allow, folderId, list)) {
    return { allowed: false, code: 'forbidden', message: FORBIDDEN, campus: '' };
  }
  const ids = Array.isArray(allow.folders) ? allow.folders : [];
  const visible = allow.is_admin ? list : list.filter((f) => f && ids.includes(f.id));
  const homeId = allow.home_folder && visible.some((f) => f && f.id === allow.home_folder)
    ? allow.home_folder
    : (((visible.find((f) => f && f.enabled) || visible[0]) || {}).id || '');
  const homeRow = visible.find((f) => f && f.id === homeId) || null;
  const folder = list.find((f) => f && f.id === folderId) || null;
  const homeCampus = collapse(campusLabel(homeRow)).toLowerCase();
  const targetCampus = collapse(campusLabel(folder)).toLowerCase();
  if (!homeCampus || !targetCampus || homeCampus !== targetCampus) {
    return { allowed: false, code: 'wrong_campus', message: WRONG_CAMPUS, campus: collapse(campusLabel(homeRow)) };
  }
  return { allowed: true, code: '', message: '', campus: collapse(campusLabel(folder)) };
}

// One entry per person slot in the saved proposal, in plan date order. Shadow
// positions and blank names are left out.
function proposalAssignments(proposal, scheduleOverride) {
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
      if (!pos || /shadow/i.test(pos)) continue;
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

function makePco({ env, fetchImpl, retryBaseMs }) {
  const authHeader = pcoAuthHeader(env);

  function pcoError(status, detail, message) {
    const err = new Error(message || `PCO request failed (${status})`);
    err.status = status;
    err.detail = detail || '';
    return err;
  }

  async function readDetail(res) {
    try {
      const text = await res.text();
      try {
        const data = JSON.parse(text);
        const first = data && Array.isArray(data.errors) && data.errors[0];
        const d = first && (first.detail || first.title);
        if (d) return collapse(String(d)).slice(0, 180);
      } catch (_e) {
        // plain text body
      }
      return collapse(text).slice(0, 180);
    } catch (_e) {
      return '';
    }
  }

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
      console.error('push-pco: PCO read failed', res.status, path.split('?')[0]);
      if ((res.status === 429 || res.status >= 500) && attempt < PCO_ATTEMPTS - 1) {
        await wait(retryBaseMs * (attempt + 1));
        continue;
      }
      throw pcoError(res.status, await readDetail(res));
    }
    throw pcoError(lastStatus, '');
  }

  async function getAll(path) {
    const perPage = 100;
    const out = [];
    for (let offset = 0; offset < 5000; offset += perPage) {
      const sep = path.includes('?') ? '&' : '?';
      const body = await get(`${path}${sep}per_page=${perPage}&offset=${offset}`);
      const rows = (body && body.data) || [];
      out.push(...rows);
      if (rows.length < perPage) break;
    }
    return out;
  }

  // Add one person to one plan position. prepare_notification: true marks the
  // assignment as waiting for a scheduling email from Planning Center; it does
  // not send any email. 429 is retried (the request was not processed).
  async function addTeamMember(serviceTypeId, planId, attributes) {
    const path = `/service_types/${encodeURIComponent(serviceTypeId)}/plans/${encodeURIComponent(planId)}/team_members`;
    const headers = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'worship-scheduler',
    };
    for (let attempt = 0; attempt < PCO_ATTEMPTS; attempt++) {
      let res;
      try {
        res = await fetchImpl(pcoBase(env) + path, {
          method: 'POST',
          headers,
          body: JSON.stringify({ data: { type: 'PlanPerson', attributes } }),
        });
      } catch (e) {
        throw pcoError(0, '', 'Planning Center did not answer.');
      }
      if (res.ok) {
        try {
          return await res.json();
        } catch (_e) {
          return {};
        }
      }
      if (res.status === 429 && attempt < PCO_ATTEMPTS - 1) {
        await wait(retryBaseMs * (attempt + 1));
        continue;
      }
      throw pcoError(res.status, await readDetail(res));
    }
    throw pcoError(429, '');
  }

  // Undo only: remove one plan team member that this app added. A 404 means
  // the person is already gone from the plan, which is not an error.
  async function deleteTeamMember(serviceTypeId, planId, teamMemberId) {
    const path = `/service_types/${encodeURIComponent(serviceTypeId)}/plans/${encodeURIComponent(planId)}/team_members/${encodeURIComponent(teamMemberId)}`;
    const headers = { Authorization: authHeader, Accept: 'application/json', 'User-Agent': 'worship-scheduler' };
    for (let attempt = 0; attempt < PCO_ATTEMPTS; attempt++) {
      let res;
      try {
        res = await fetchImpl(pcoBase(env) + path, { method: 'DELETE', headers });
      } catch (e) {
        throw pcoError(0, '', 'Planning Center did not answer.');
      }
      if (res.status === 404) return { gone: true };
      if (res.ok) return { gone: false };
      if (res.status === 429 && attempt < PCO_ATTEMPTS - 1) {
        await wait(retryBaseMs * (attempt + 1));
        continue;
      }
      throw pcoError(res.status, await readDetail(res));
    }
    throw pcoError(429, '');
  }

  return { get, getAll, addTeamMember, deleteTeamMember };
}

function personNameOf(row) {
  return collapse(row && row.attributes && row.attributes.full_name);
}

async function handlePushPco(req, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const env = deps.env || {};
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const retryBaseMs = deps.retryBaseMs == null ? PCO_RETRY_BASE_MS : Number(deps.retryBaseMs);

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
  } catch (_e) {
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
  } catch (_e) {
    allow = null;
  }
  if (!allow) return fail('forbidden', 'You do not have access to this folder.', 403);

  let body = {};
  try {
    body = await req.json();
  } catch (_e) {
    body = {};
  }
  const folderId = String(body.folderId || '').trim();
  const month = String(body.month || '').trim();
  if (!folderId || !/^\d{4}-\d{2}$/.test(month)) return fail('failed', FAILED);
  const requestedAction = String(body.action || 'push').toLowerCase();
  const action = requestedAction === 'undo' ? 'undo' : (requestedAction === 'check' ? 'check' : 'push');
  const picksIn = body.picks && typeof body.picks === 'object' && !Array.isArray(body.picks) ? body.picks : {};

  // 3. Folder list, editor check and the home campus guard.
  let folders = [];
  try {
    const stRes = await fetchImpl(
      `${supabaseUrl}/rest/v1/service_types?select=id,name,enabled,campus,pco_campus,folder_path,roster&order=name.asc`,
      { headers: adminHeaders }
    );
    if (!stRes.ok) throw new Error(`folders ${stRes.status}`);
    folders = await stRes.json();
  } catch (_e) {
    try {
      const stRes = await fetchImpl(
        `${supabaseUrl}/rest/v1/service_types?select=id,name,enabled,roster&order=name.asc`,
        { headers: adminHeaders }
      );
      folders = stRes.ok ? await stRes.json() : [];
    } catch (_e2) {
      folders = [];
    }
  }
  if (!Array.isArray(folders)) folders = [];
  const guard = pushGuard(allow, folderId, folders);
  if (!guard.allowed) {
    return fail(guard.code, guard.message, guard.code === 'forbidden' ? 403 : 200);
  }
  // Refuse past months before any proposal read or Planning Center call.
  // Undo stays open so a mistaken past push can still be reversed.
  if (action !== 'undo' && isPastMonth(month, now())) {
    return fail('past_month', PAST_MONTH);
  }
  const folder = folders.find((f) => f && String(f.id) === folderId) || {};

  // 4. Read the saved proposal (saved edits win over the generated proposal).
  let schedRow = null;
  try {
    const scRes = await fetchImpl(
      `${supabaseUrl}/rest/v1/schedules?folder_id=eq.${encodeURIComponent(folderId)}&month=eq.${encodeURIComponent(month)}&select=*`,
      { headers: adminHeaders }
    );
    const rows = scRes.ok ? await scRes.json() : [];
    schedRow = Array.isArray(rows) ? rows[0] || null : null;
  } catch (_e) {
    schedRow = null;
  }
  if (!schedRow) return fail('no_proposal', NO_PROPOSAL);
  const proposal = schedRow.data && typeof schedRow.data === 'object' ? schedRow.data : {};
  const schedule = schedRow.manual_edits != null ? schedRow.manual_edits : (proposal.schedule || {});
  const assignments = proposalAssignments(proposal, schedule);
  if (!assignments.length) return fail('empty', EMPTY);

  if (!String(env.PCO_CLIENT_ID || '').trim() || !String(env.PCO_CLIENT_SECRET || '').trim()) {
    console.error('push-pco: PCO secrets missing');
    return fail('not_set_up', NOT_SETUP);
  }

  // Undo removes only the plan team members recorded by the last push. It
  // never touches anyone else on the plans, and it never adds anyone.
  if (action === 'undo') {
    if (!schedRow) return fail('no_proposal', NO_PROPOSAL);
    const summary = schedRow.push_summary && typeof schedRow.push_summary === 'object' ? schedRow.push_summary : {};
    const members = Array.isArray(summary.added_members) ? summary.added_members.filter(Boolean) : [];
    if (!members.length) return fail('nothing_to_undo', NOTHING_TO_UNDO);
    try {
      const pco = makePco({ env, fetchImpl, retryBaseMs });
      const removed = [];
      const alreadyGone = [];
      const failed = [];
      const remaining = [];
      let writeRefused = false;
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        const planId = String(m.planId || '');
        const memberId = String(m.teamMemberId || '');
        if (!planId || !memberId) continue;
        try {
          const r = await pco.deleteTeamMember(folderId, planId, memberId);
          const item = { name: collapse(m.name), date: collapse(m.date), position: collapse(m.position) };
          if (r.gone) alreadyGone.push(item);
          else removed.push(item);
        } catch (e) {
          const status = Number(e && e.status) || 0;
          if (status === 401 || status === 403) {
            writeRefused = true;
            console.error('push-pco: Planning Center refused the undo', status);
            for (let j = i; j < members.length; j++) remaining.push(members[j]);
            break;
          }
          console.error('push-pco: undo failed', planId, status || 'error');
          failed.push({
            name: collapse(m.name),
            date: collapse(m.date),
            position: collapse(m.position),
            reason: (e && e.detail) ? e.detail : 'Planning Center did not answer.',
          });
          remaining.push(m);
        }
      }
      const cleared = remaining.length === 0;
      let updated = false;
      try {
        let patchBody = null;
        if (cleared) patchBody = { pushed_at: null, push_summary: null };
        else if (remaining.length < members.length) patchBody = { push_summary: { ...summary, added_members: remaining } };
        if (patchBody) {
          const upRes = await fetchImpl(
            `${supabaseUrl}/rest/v1/schedules?folder_id=eq.${encodeURIComponent(folderId)}&month=eq.${encodeURIComponent(month)}`,
            {
              method: 'PATCH',
              headers: { ...adminHeaders, Prefer: 'return=minimal' },
              body: JSON.stringify(patchBody),
            }
          );
          updated = upRes.ok;
          if (!upRes.ok) console.error('push-pco: undo marker update failed', upRes.status);
        }
      } catch (_e) {
        updated = false;
        console.error('push-pco: undo marker update failed', 'error');
      }
      console.log('push-pco: undo done', folderId, month, removed.length, alreadyGone.length, failed.length, writeRefused ? 'write_refused' : 'ok');
      if (writeRefused) {
        return json({
          ok: false,
          code: 'write_forbidden',
          message: WRITE_REFUSED,
          action: 'undo',
          removed: removed.length,
          already_gone: alreadyGone.length,
          failed,
          cleared,
          updated,
        });
      }
      return json({
        ok: true,
        action: 'undo',
        removed: removed.length,
        already_gone: alreadyGone.length,
        failed,
        cleared,
        updated,
      });
    } catch (e) {
      const status = Number(e && e.status) || 0;
      console.error('push-pco: undo failed', status || 'error', e && e.message);
      if (status === 401 || status === 403) return fail('write_forbidden', WRITE_REFUSED, 200, `pco_${status}`);
      return fail('failed', UNDO_FAILED, 200, status ? `pco_${status}` : 'pco_failed');
    }
  }

  try {
    const pco = makePco({ env, fetchImpl, retryBaseMs });
    const roster = Array.isArray(folder.roster) ? folder.roster : [];

    // 5. Read all people once. Reads only. Used for the name check and the push.
    const peopleRows = await pco.getAll('/people');
    const pcoPeopleByName = new Map();
    const pcoPeopleById = new Map();
    for (const p of peopleRows) {
      const name = personNameOf(p).toLowerCase();
      const id = String((p && p.id) || '');
      if (!id) continue;
      pcoPeopleById.set(id, personNameOf(p));
      if (!name) continue;
      if (!pcoPeopleByName.has(name)) pcoPeopleByName.set(name, new Set());
      pcoPeopleByName.get(name).add(id);
    }
    function resolvePerson(name) {
      const key = collapse(name).toLowerCase();
      const ids = new Set();
      for (const r of roster) {
        if (r && r.personId && collapse(r.name).toLowerCase() === key) ids.add(String(r.personId));
      }
      if (!ids.size) for (const id of pcoPeopleByName.get(key) || []) ids.add(id);
      const list = [...ids];
      if (!list.length) return { ids: [], error: 'Not found in Planning Center.' };
      if (list.length > 1) return { ids: list, error: 'More than one person in Planning Center has this name.' };
      return { ids: list, id: list[0] };
    }

    // Check step: no writes. Return each name that matches more than one person
    // in Planning Center, with short details so the leader can pick the right one.
    if (action === 'check') {
      const checkPlanIds = [...new Set(assignments.map((a) => a.planId))];
      const names = [];
      const seenNames = new Set();
      for (const a of assignments) {
        const key = collapse(a.name).toLowerCase();
        if (seenNames.has(key)) continue;
        seenNames.add(key);
        names.push(collapse(a.name));
      }
      const ambiguous = [];
      for (const name of names) {
        const person = resolvePerson(name);
        if (!person.ids || person.ids.length < 2) continue;
        const candidates = [];
        for (const id of person.ids) {
          let detail = '';
          try {
            const pRes = await pco.get(`/people/${encodeURIComponent(id)}`);
            const attrs = (pRes && pRes.data && pRes.data.attributes) || {};
            const bits = [];
            if (attrs.grade != null && collapse(attrs.grade)) bits.push(`Grade ${collapse(attrs.grade)}`);
            if (attrs.status && /inactive/i.test(String(attrs.status))) bits.push('Inactive');
            try {
              const eRes = await pco.get(`/people/${encodeURIComponent(id)}/emails?per_page=1`);
              const addr = eRes && Array.isArray(eRes.data) && eRes.data[0] && eRes.data[0].attributes && eRes.data[0].attributes.address;
              if (addr) bits.push(collapse(addr));
            } catch (_e) {
              // No email detail; the name and id still tell the choices apart.
            }
            detail = bits.join(' · ');
          } catch (_e) {
            detail = '';
          }
          candidates.push({ id, name: pcoPeopleById.get(id) || name, detail });
        }
        ambiguous.push({ name, candidates });
      }
      return json({ ok: true, action: 'check', total: assignments.length, plans: checkPlanIds.length, ambiguous });
    }

    // 5b. Read the folder's team positions once for the push. Reads only.
    const teamPositionRows = await pco.getAll(`/service_types/${encodeURIComponent(folderId)}/team_positions`);
    const teamsByPosition = new Map();
    for (const tp of teamPositionRows) {
      const pos = collapse(tp && tp.attributes && tp.attributes.name).toLowerCase();
      const rel = tp && tp.relationships && tp.relationships.team && tp.relationships.team.data;
      const teamId = rel ? String(rel.id) : '';
      if (!pos || !teamId) continue;
      if (!teamsByPosition.has(pos)) teamsByPosition.set(pos, new Set());
      teamsByPosition.get(pos).add(teamId);
    }

    // 6. What each target plan already has. Also note which team each existing
    // position uses so a position that exists on more than one team is settled.
    const planIds = [...new Set(assignments.map((a) => a.planId))];
    const existing = new Set();
    const planReadFailed = new Set();
    const teamVotes = new Map();
    await Promise.all(
      planIds.map(async (planId) => {
        try {
          const rows = await pco.getAll(
            `/service_types/${encodeURIComponent(folderId)}/plans/${encodeURIComponent(planId)}/team_members`
          );
          for (const m of rows) {
            const a = (m && m.attributes) || {};
            const pos = collapse(a.team_position_name).toLowerCase();
            const relPerson = m && m.relationships && m.relationships.person && m.relationships.person.data;
            const personId = relPerson ? String(relPerson.id) : String(a.person_id || '');
            if (!pos || !personId) continue;
            if (a.shadow === true || /shadow/i.test(pos)) continue;
            existing.add(`${planId}|${personId}|${pos}`);
            const relTeam = m && m.relationships && m.relationships.team && m.relationships.team.data;
            if (relTeam && relTeam.id) {
              if (!teamVotes.has(pos)) teamVotes.set(pos, new Map());
              const votes = teamVotes.get(pos);
              const tid = String(relTeam.id);
              votes.set(tid, (votes.get(tid) || 0) + 1);
            }
          }
        } catch (e) {
          planReadFailed.add(planId);
          console.error('push-pco: plan read failed', planId, Number(e && e.status) || 'error');
        }
      })
    );

    function resolveTeam(position) {
      const pos = collapse(position).toLowerCase();
      const candidates = [...(teamsByPosition.get(pos) || [])];
      if (!candidates.length) return { error: 'Position not found in Planning Center.' };
      const votes = teamVotes.get(pos);
      if (votes && votes.size) {
        const voted = candidates.filter((id) => votes.has(id)).sort((a, b) => votes.get(b) - votes.get(a));
        if (voted.length && votes.get(voted[0]) > (votes.get(voted[1]) || 0)) return { id: voted[0] };
      }
      if (candidates.length > 1) return { error: 'Position is on more than one team in Planning Center.' };
      return { id: candidates[0] };
    }

    // 7. Add each person one at a time. A failure is reported for that person
    // and the push continues. A refused connection stops the push.
    let added = 0;
    let already = 0;
    const failed = [];
    const seen = new Set();
    const addedMembers = [];
    const usedPicks = {};
    const picksByKey = new Map();
    for (const [k, v] of Object.entries(picksIn)) {
      const kk = collapse(k).toLowerCase();
      const vv = String(v == null ? '' : v).trim();
      if (kk && vv) picksByKey.set(kk, vv);
    }
    let writeRefused = false;

    for (const a of assignments) {
      const posLower = collapse(a.position).toLowerCase();
      if (planReadFailed.has(a.planId)) {
        failed.push({ name: a.name, date: a.date, position: a.position, reason: 'Could not read this plan from Planning Center.' });
        continue;
      }
      const person = resolvePerson(a.name);
      let personId = person.id || '';
      if (!personId && person.ids && person.ids.length > 1) {
        const nameKey = collapse(a.name).toLowerCase();
        const picked = picksByKey.get(nameKey);
        if (picked && person.ids.includes(picked)) {
          personId = picked;
          usedPicks[collapse(a.name)] = picked;
        }
      }
      if (!personId) {
        failed.push({ name: a.name, date: a.date, position: a.position, reason: person.error });
        continue;
      }
      const key = `${a.planId}|${personId}|${posLower}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (existing.has(key)) {
        already += 1;
        continue;
      }
      const team = resolveTeam(a.position);
      if (!team.id) {
        failed.push({ name: a.name, date: a.date, position: a.position, reason: team.error });
        continue;
      }
      try {
        const created = await pco.addTeamMember(folderId, a.planId, {
          person_id: personId,
          team_id: team.id,
          team_position_name: a.position,
          prepare_notification: true,
        });
        const memberId = String((created && created.data && created.data.id) || '');
        addedMembers.push({ planId: a.planId, teamMemberId: memberId, personId, name: a.name, date: a.date, position: a.position });
        added += 1;
        existing.add(key);
      } catch (e) {
        const status = Number(e && e.status) || 0;
        if (status === 401 || status === 403) {
          writeRefused = true;
          console.error('push-pco: Planning Center refused the write', status);
          break;
        }
        console.error('push-pco: add failed', a.planId, status || 'error');
        const reason = (e && e.detail)
          ? e.detail
          : (status === 404 || status === 422 || status === 400
            ? 'Planning Center did not accept this person for this position. Check that they are on the team and not blocked out.'
            : 'Planning Center did not answer.');
        failed.push({ name: a.name, date: a.date, position: a.position, reason });
      }
    }

    // 8. Mark the proposal as pushed (date/time and a short summary). This is a
    // Supabase write only; Planning Center is not touched again.
    const pushedAt = new Date(now()).toISOString();
    const shouldMark = added > 0 || !writeRefused;
    let pushed = false;
    if (shouldMark) {
      const summary = {
        added,
        already,
        skipped: failed.length,
        failed: failed.map((f) => ({ name: f.name, date: f.date, position: f.position, reason: f.reason })),
        total: assignments.length,
        plans: planIds.length,
        by: email,
        picks: usedPicks,
        added_members: addedMembers,
      };
      try {
        const upRes = await fetchImpl(
          `${supabaseUrl}/rest/v1/schedules?folder_id=eq.${encodeURIComponent(folderId)}&month=eq.${encodeURIComponent(month)}`,
          {
            method: 'PATCH',
            headers: { ...adminHeaders, Prefer: 'return=minimal' },
            body: JSON.stringify({ pushed_at: pushedAt, push_summary: summary }),
          }
        );
        pushed = upRes.ok;
        if (!upRes.ok) console.error('push-pco: mark pushed failed', upRes.status);
      } catch (_e) {
        pushed = false;
        console.error('push-pco: mark pushed failed', 'error');
      }
    }

    console.log('push-pco: done', folderId, month, added, already, failed.length, writeRefused ? 'write_refused' : 'ok');

    if (writeRefused) {
      return json({
        ok: false,
        code: 'write_forbidden',
        message: WRITE_REFUSED,
        added,
        already,
        failed,
        plans: planIds.length,
        pushed,
        pushed_at: shouldMark ? pushedAt : '',
      });
    }
    return json({
      ok: true,
      added,
      already,
      failed,
      total: assignments.length,
      plans: planIds.length,
      pushed,
      pushed_at: pushedAt,
    });
  } catch (e) {
    const status = Number(e && e.status) || 0;
    console.error('push-pco: failed', status || 'error', e && e.message);
    if (status === 401 || status === 403) return fail('write_forbidden', WRITE_REFUSED, 200, `pco_${status}`);
    return fail('failed', FAILED, 200, status ? `pco_${status}` : 'pco_failed');
  }
}


Deno.serve((req: Request) =>
  handlePushPco(req, {
    fetchImpl: fetch,
    env: {
      SUPABASE_URL: Deno.env.get('SUPABASE_URL') || '',
      SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY') || '',
      SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
      PCO_CLIENT_ID: Deno.env.get('PCO_CLIENT_ID') || '',
      PCO_CLIENT_SECRET: Deno.env.get('PCO_CLIENT_SECRET') || '',
      PCO_API_BASE: Deno.env.get('PCO_API_BASE') || '',
    },
  })
);
