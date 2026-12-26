// Supabase Edge Function: pushes one saved proposal's people to Planning Center.
//
// This is the only code in the app that writes to Planning Center. It adds
// each person to their position on the matching plan with a prepared
// notification and never sends scheduling emails. Only an editor can push,
// and only to a folder on the leader's home campus.
//
// Function secrets (see SETUP.md): PCO_CLIENT_ID, PCO_CLIENT_SECRET (same
// values as month-plans), SUPABASE_URL, SUPABASE_ANON_KEY,
// SUPABASE_SERVICE_ROLE_KEY (provided by Supabase).

import { handlePushPco } from '../_shared/push-pco.js';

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
