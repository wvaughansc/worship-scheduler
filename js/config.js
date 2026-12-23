// Public configuration for the static page. These values are safe to commit:
// the Supabase URL and anon (publishable) key only allow what row level security
// permits, and nothing is readable until Google sign-in and the allowlist check.
//
// Fill these in after you create the Supabase project (see SETUP.md):
//   SUPABASE_URL      e.g. https://<project-ref>.supabase.co
//   SUPABASE_ANON_KEY e.g. the "anon public" / "publishable" key from Project Settings -> API
//
// The Google OAuth client ID and secret live in the Supabase dashboard
// (Authentication -> Providers -> Google) and Google Cloud. The page does not
// need the client ID at runtime.
export const CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",
  GOOGLE_CLIENT_ID: "",
};
