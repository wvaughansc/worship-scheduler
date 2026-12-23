// Public configuration for the static page. These values are safe to commit:
// the Supabase URL and anon (publishable) key only allow what row level security
// permits, and nothing is readable until Google sign-in and the allowlist check.
//
// The Google OAuth client ID and secret live in the Supabase dashboard
// (Authentication -> Providers -> Google) and Google Cloud. The page does not
// need the client ID at runtime.
export const CONFIG = {
  SUPABASE_URL: "https://kbxpguoqmksmeegyazzy.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_fo5chxqgCQiBN1nZYuQhlQ__2EO2YLb",
  GOOGLE_CLIENT_ID: "",
};
