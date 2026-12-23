// Supabase Edge Function: loads one folder's Planning Center plans for one
// month and saves a copy to schedule_plans for the page. Read-only toward
// Planning Center; it never builds a proposal and never starts a workflow.
//
// Function secrets (see SETUP.md): PCO_CLIENT_ID, PCO_CLIENT_SECRET (same
// values as the GitHub secrets), SUPABASE_URL, SUPABASE_ANON_KEY,
// SUPABASE_SERVICE_ROLE_KEY (provided by Supabase).

import { handleMonthPlans } from '../_shared/month-plans.js';

Deno.serve((req: Request) =>
  handleMonthPlans(req, {
    fetchImpl: fetch,
    env: {
      SUPABASE_URL: Deno.env.get('SUPABASE_URL') || '',
      SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY') || '',
      SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
      PCO_CLIENT_ID: Deno.env.get('PCO_CLIENT_ID') || '',
      PCO_CLIENT_SECRET: Deno.env.get('PCO_CLIENT_SECRET') || '',
      PCO_API_BASE: Deno.env.get('PCO_API_BASE') || '',
      PCO_TOKEN_URL: Deno.env.get('PCO_TOKEN_URL') || '',
    },
  })
);
