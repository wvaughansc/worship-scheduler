// Supabase Edge Function: starts a schedule build and reports its status.
//
// The page calls this function with the signed-in user's token. The function
// checks the allowlist with the service role key, then starts the schedule
// workflow with a fine-grained token that lives only in function secrets.
// The token, the repository name and the service name never go to the page.
//
// Function secrets (see SETUP.md):
//   GITHUB_TOKEN              fine-grained token: Actions read/write, Contents read
//   GITHUB_REPO               owner/repo, for example "wvaughansc/worship-scheduler"
//   SUPABASE_URL              provided by Supabase
//   SUPABASE_ANON_KEY         provided by Supabase
//   SUPABASE_SERVICE_ROLE_KEY provided by Supabase

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const FAILED = 'Could not build the schedule. Try again in a minute.';
const NOT_SETUP = 'Building from the page is not set up yet. Ask your admin to check setup.';

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function fail(message: string, code = 'failed', status = 200): Response {
  return json({ ok: false, code, message }, status);
}

// Same rule as the app's editor check: active editor, admin or home folder.
function canEditFolder(allow: any, folderId: string, folders: any[]): boolean {
  if (!allow || !allow.active) return false;
  if (allow.role !== 'editor') return false;
  if (allow.is_admin) return true;
  const ids: string[] = Array.isArray(allow.folders) ? allow.folders : [];
  if (!ids.includes(folderId)) return false;
  const allowed = (Array.isArray(folders) ? folders : []).filter((f) => f && ids.includes(f.id));
  const home = allow.home_folder && ids.includes(allow.home_folder)
    ? allow.home_folder
    : (((allowed.find((f) => f.enabled) || allowed[0]) || {}).id || '');
  return home === folderId;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return fail(FAILED);

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const ghToken = Deno.env.get('GITHUB_TOKEN') || '';
  const ghRepo = (Deno.env.get('GITHUB_REPO') || '').trim();
  const ghHeaders = {
    Authorization: `Bearer ${ghToken}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'worship-scheduler',
    'Content-Type': 'application/json',
  };

  const auth = req.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!token) return fail('Please sign in again.', 'unauthorized', 401);

  // 1. Verify the caller's sign-in token.
  let user: any = null;
  try {
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    });
    if (userRes.ok) user = await userRes.json();
  } catch (_e) {
    user = null;
  }
  const email = String((user && user.email) || '').toLowerCase();
  if (!email) return fail('Please sign in again.', 'unauthorized', 401);

  // 2. Check the allowlist (service role, server side only).
  const adminHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };
  let allow: any = null;
  try {
    const alRes = await fetch(
      `${supabaseUrl}/rest/v1/allowlist?email=eq.${encodeURIComponent(email)}&active=eq.true&select=*`,
      { headers: adminHeaders }
    );
    const rows = alRes.ok ? await alRes.json() : [];
    allow = Array.isArray(rows) ? rows[0] : null;
  } catch (_e) {
    allow = null;
  }
  if (!allow) return fail('You do not have access to build schedules. Ask your admin.', 'forbidden', 403);

  let body: any = {};
  try {
    body = await req.json();
  } catch (_e) {
    body = {};
  }
  const action = String(body.action || 'run');

  // 3. Status check for a run that was already started.
  if (action === 'status') {
    const runId = Number(body.runId);
    if (!Number.isInteger(runId) || runId <= 0) return fail(FAILED);
    if (!ghToken || !ghRepo) return fail(NOT_SETUP, 'not_set_up');
    try {
      const res = await fetch(`https://api.github.com/repos/${ghRepo}/actions/runs/${runId}`, { headers: ghHeaders });
      if (!res.ok) return fail(FAILED);
      const run = await res.json();
      const status = String(run.status || '').toLowerCase();
      if (status === 'completed') {
        return json({ ok: true, runId, state: 'finished', conclusion: String(run.conclusion || '').toLowerCase() });
      }
      if (status === 'in_progress') return json({ ok: true, runId, state: 'running', conclusion: '' });
      return json({ ok: true, runId, state: 'queued', conclusion: '' });
    } catch (_e) {
      return fail(FAILED);
    }
  }

  // 4. Start a build for one folder and month.
  const folderId = String(body.folderId || '');
  const month = String(body.month || '');
  if (!folderId || !/^\d{4}-\d{2}$/.test(month)) return fail(FAILED);

  let folders: any[] = [];
  let ignoreAvColumn = true;
  try {
    const stRes = await fetch(`${supabaseUrl}/rest/v1/service_types?select=id,enabled,ignore_av&order=name.asc`, { headers: adminHeaders });
    if (stRes.ok) folders = await stRes.json();
    else ignoreAvColumn = false;
  } catch (_e) {
    folders = [];
    ignoreAvColumn = false;
  }
  // Older databases may not have the ignore_av column yet. Fall back safely:
  // read the folder list without it, and use the value sent by the page.
  if (!ignoreAvColumn) {
    try {
      const stRes = await fetch(`${supabaseUrl}/rest/v1/service_types?select=id,enabled&order=name.asc`, { headers: adminHeaders });
      folders = stRes.ok ? await stRes.json() : [];
    } catch (_e) {
      folders = [];
    }
  }
  if (!Array.isArray(folders)) folders = [];
  if (!canEditFolder(allow, folderId, folders)) {
    return fail('Only an editor for this folder can build it.', 'forbidden', 403);
  }
  if (!ghToken || !ghRepo) return fail(NOT_SETUP, 'not_set_up');

  // AV filtering for this run: the folder setting, the page's Ignore AV state,
  // or an unchecked "Show AV positions" box all leave AV positions out.
  const folderRow = folders.find((f: any) => String(f && f.id) === folderId) || null;
  const folderIgnoresAv = !!(ignoreAvColumn && folderRow && folderRow.ignore_av === true);
  const fromPage = typeof body.ignoreAv === 'boolean' || typeof body.showAv === 'boolean';
  const ignoreAv = folderIgnoresAv || body.ignoreAv === true || body.showAv === false;
  const ignoreAvInput = ignoreAv ? 'true' : 'false';
  console.log('run-schedule: start', folderId, month, 'ignore_av', ignoreAvInput, 'source', fromPage ? 'page+db' : 'db');

  const startedAfter = Date.now() - 10000;
  try {
    const dispatch = await fetch(
      `https://api.github.com/repos/${ghRepo}/actions/workflows/schedule.yml/dispatches`,
      {
        method: 'POST',
        headers: ghHeaders,
        body: JSON.stringify({ ref: 'main', inputs: { month, folder: folderId, build: 'true', ignore_av: ignoreAvInput } }),
      }
    );
    if (!dispatch.ok) {
      console.error('run-schedule: dispatch failed', dispatch.status);
      return fail(FAILED, 'failed', 200, `dispatch_${dispatch.status}`);
    }
  } catch (e) {
    console.error('run-schedule: dispatch error', e && e.message);
    return fail(FAILED, 'failed', 200, 'dispatch_error');
  }

  // Find the new run id. The dispatch call does not return it, so read the run list.
  for (let i = 0; i < 8; i++) {
    try {
      const runsRes = await fetch(
        `https://api.github.com/repos/${ghRepo}/actions/workflows/schedule.yml/runs?event=workflow_dispatch&branch=main&per_page=5`,
        { headers: ghHeaders }
      );
      if (runsRes.ok) {
        const data = await runsRes.json();
        const runs = Array.isArray(data && data.workflow_runs) ? data.workflow_runs : [];
        const match = runs.find((r: any) => Date.parse(r.created_at) >= startedAfter);
        if (match && match.id) return json({ ok: true, runId: match.id, state: 'queued' });
      }
    } catch (_e) {
      // keep trying briefly
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.error('run-schedule: run id not found');
  return fail(FAILED, 'failed', 200, 'run_id_missing');
});
