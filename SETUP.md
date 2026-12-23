# Setup

This file lists exactly what to click. The code is already in `wvaughansc/worship-scheduler`.

> **Supabase project status:** the new project could **not** be created automatically because the Supabase organization `wvaughansc's Org` is already at the free plan limit (2 active free projects: `db-meter` and `wvaughansc's Project`). Free one slot first (pause or delete one of those projects, or upgrade the organization), then create the new project as below. Optionally, tell Freebuff when a slot is free and the project can be created for you.

## 1. Create the Supabase project

1. Open <https://supabase.com/dashboard>. Pick the organization `wvaughansc's Org`.
2. If you see the free project limit: open the project you do not need, then **Project Settings -> General -> Pause project** (or delete it). Or upgrade the organization under **Organization -> Billing**.
3. Click **New project**.
   - Name: `worship-scheduler`
   - Database password: generate one and store it in a password manager (never commit it).
   - Region: `East US (North Virginia)` (`us-east-1`).
   - Plan: Free.
4. Wait until the project is healthy. Note the **Project ref** in the URL: `https://supabase.com/dashboard/project/<project-ref>`. The project URL is `https://<project-ref>.supabase.co`.

## 2. Create the tables and security rules

1. In the Supabase dashboard for the new project, open **SQL Editor -> New query**.
2. Paste the entire contents of `sql/schema.sql` from this repo and click **Run**. (Upgrading an existing project: run the same file again. It is safe to run more than once and adds the `service_types.campus` column used for campus overrides.)
3. The last statement adds the first allowlist row for `wvaughan@gracechurchsc.org` (editor, admin). If Will's Google / Planning Center email is different, run:
   ```sql
   update public.allowlist set email = 'his-real-email@example.com' where email = 'wvaughan@gracechurchsc.org';
   ```
   (Check `select * from public.allowlist;` first.)

## 3. Google sign-in

1. In Google Cloud Console (<https://console.cloud.google.com>) open (or create) the OAuth client for this app: **APIs & Services -> Credentials -> Create credentials -> OAuth client ID -> Web application**.
2. Under **Authorized redirect URIs**, add the Supabase callback URL:
   ```
   https://<project-ref>.supabase.co/auth/v1/callback
   ```
   (This is the exact URL to enter in Google Cloud. It uses the project ref from step 1.)
3. Under **Authorized JavaScript origins**, add:
   ```
   https://wvaughansc.github.io
   ```
4. Copy the **Client ID** and **Client secret**.
5. In Supabase: **Authentication -> Providers -> Google** -> enable, paste the Client ID and Client secret, **Save**.
6. In Supabase: **Authentication -> URL Configuration**:
   - **Site URL**: `https://wvaughansc.github.io/worship-scheduler/`
   - **Redirect URLs**: add `https://wvaughansc.github.io/worship-scheduler/`
   - (For local previews, also add the preview URL, e.g. `https://<preview-host>/`.)
7. In Google Cloud, the **Authorized redirect URIs** stays `https://<project-ref>.supabase.co/auth/v1/callback` (the page sends users back to `https://wvaughansc.github.io/worship-scheduler/`, which Supabase allows via the Redirect URLs above).

## 4. Fill in the page config

1. In Supabase: **Project Settings -> API** (or **Project Settings -> API Keys**).
2. Copy the **Project URL** and the **anon / publishable** key (safe for the browser).
3. Edit `js/config.js` in this repo:
   ```js
   export const CONFIG = {
     SUPABASE_URL: "https://<project-ref>.supabase.co",
     SUPABASE_ANON_KEY: "<anon or publishable key>",
     GOOGLE_CLIENT_ID: "<Google OAuth client ID, for reference only>",
   };
   ```
   The Google client secret never goes in this file. It stays in Supabase.
4. Commit the change to `main`.

## 5. GitHub Actions secrets

In GitHub: repo `wvaughansc/worship-scheduler` -> **Settings -> Secrets and variables -> Actions -> New repository secret**. Add:

| Secret name | Value |
| --- | --- |
| `PCO_CLIENT_ID` | Same value as in `wvaughansc/notion-sync` (copy it there; GitHub does not let one repo read another repo's secret). |
| `PCO_CLIENT_SECRET` | Same value as in `wvaughansc/notion-sync`. |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase **service_role / secret** key from **Project Settings -> API**. Server-side only; never put it in the page. |

`PCO_SERVICE_TYPE_ID` from `notion-sync` is not needed: this app reads all service types and lets you turn folders on in the Access tab.

## 6. Turn on GitHub Pages

1. Repo `wvaughansc/worship-scheduler` -> **Settings -> Pages**.
2. **Source**: **Deploy from a branch**. **Branch**: `main`, folder `/ (root)`. **Save**.
3. After a minute the page is at `https://wvaughansc.github.io/worship-scheduler/`.
   - If you prefer GitHub Actions for Pages, choose **GitHub Actions** instead; no extra workflow is required for the branch option.

## 7. First run

1. Repo -> **Actions -> Worship schedule -> Run workflow**.
   - `month`: leave blank (next month) or enter `YYYY-MM`.
   - `folder`: leave blank (all enabled folders) or enter a service type id or part of its name (e.g. `Greer`).
2. First run:
   - Pulls all Planning Center service types into `service_types` as folders. Only the Greer adult folder (name like Greer 9am & 11am, Greer Adult Worship) is turned on; all others start off.
   - Snapshots all Planning Center people into `pco_people`.
   - Builds the roster for each target folder from the people on its Planning Center teams only. The full Planning Center people list is saved to `pco_people` for the rules search box, not as the roster.
   - Seeds Greer rules for the Greer adult folder (see README); other folders get an empty rules file (default: at most once a month, no back-to-back).
   - Upgrades stored rules from `schemaVersion` 1 to 2 when needed (and applies the new Greer seed values where the stored value still matches the old seed).
   - Writes the month's proposal to `schedules`.
3. If the Action fails, open the run log. The usual causes are a missing secret or a Supabase URL/key mismatch.

## 8. Sign in and finish setup in the app

1. Open `https://wvaughansc.github.io/worship-scheduler/` and click **Sign in with Google** with the allowlisted email.
2. Open the **Access** tab (admin only):
   - Turn on the folders you want the Action to build (Students, Forge, ...).
   - Folders are grouped by campus. Each folder has a campus field: type a campus to override the name prefix, or leave it blank to use the prefix.
   - Add each worship leader's email: role Editor or Viewer, tick the campus or individual folders they can see (a campus checkbox ticks or clears every folder in that campus), choose their home folder, press **Save** on their row. Editors can change rules and save schedule edits only in their home folder; other folders open read-only. Viewers are read-only everywhere.
3. Open the **Rules** tab for a folder to review or change rules, or click **Start with AI** to copy the prompt plus the current rules file. Paste the AI's JSON answer into **Import rules -> Check file -> Confirm and save**.
4. Run the Action again with the new folder enabled to build its first proposal.

## Notes

- The scheduled run on the 20th builds next month for every enabled folder.
- The Action never writes to Planning Center. The page never writes to Planning Center.
- To rotate the Supabase service role key, update the `SUPABASE_SERVICE_ROLE_KEY` secret and the anon key in `js/config.js` if you also rotate the anon key.
