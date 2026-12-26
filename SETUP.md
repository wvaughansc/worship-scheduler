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
2. Paste the entire contents of `sql/schema.sql` from this repo and click **Run**. (Upgrading an existing project: run the same file again. It is safe to run more than once. It adds the `service_types` folder columns `folder_id`, `folder_name`, `folder_path` and `pco_campus` for the Planning Center folder tree, keeps `service_types.campus` as the override, adds `service_types.position_teams` for Planning Center team names per position, adds the `position_categories` table for per-folder AV / Band / Other categories, and adds the `schedule_plans` and `schedule_history` tables with their triggers, policies and grants.)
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

## 5b. Run button setup (one time): the `run-schedule` Edge Function

The **Run** button in the Schedule tab needs one Supabase Edge Function. The page never holds a GitHub token; the function keeps it as a secret. If you skip this step, the rest of the page still works, and Run shows "Building from the page is not set up yet. Ask your admin to check setup."

1. Create a fine-grained GitHub token for this repo only:
   - GitHub -> **Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens -> Generate new token**.
   - **Repository access**: only `wvaughansc/worship-scheduler`.
   - **Permissions**: **Actions: Read and write**; **Contents: Read and write**; **Metadata: Read** (automatic). Nothing else.
   - Copy the token (starts with `github_pat_`).
2. Deploy the function. In a terminal on your computer (Supabase CLI installed and signed in with `supabase login`):
   ```bash
   cd <this repo folder>
   supabase functions deploy run-schedule --project-ref <project-ref>
   ```
   (Or in the Supabase dashboard: **Edge Functions -> Deploy a new function** and upload the folder `supabase/functions/run-schedule/index.ts`.)
3. Set the function secrets. Either in the Supabase dashboard (**Project Settings -> Edge Functions -> Secrets**) or with the CLI:
   ```bash
   supabase secrets set GITHUB_TOKEN=github_pat_... GITHUB_REPO=wvaughansc/worship-scheduler --project-ref <project-ref>
   ```
   | Secret name | Value |
   | --- | --- |
   | `GITHUB_TOKEN` | The fine-grained token from step 1. |
   | `GITHUB_REPO` | `wvaughansc/worship-scheduler` |
   | `SUPABASE_URL` | Provided by Supabase automatically. Use `https://<project-ref>.supabase.co` if you set it by hand. |
   | `SUPABASE_ANON_KEY` | Provided by Supabase automatically. The anon / publishable key. |
   | `SUPABASE_SERVICE_ROLE_KEY` | Provided by Supabase automatically. Server-side only. |
4. Test: sign in as an editor on your home folder, open the **Schedule** tab, pick a month and press **Run**. You should see "Building…", then the month reloads with a fresh proposal. A month with saved changes asks for confirmation first; the replaced proposal stays under **Previous versions**.

Redeploy `run-schedule` after Round 9: the Run request now also sends the folder's AV state, and the function passes `ignore_av` to the workflow. The function still works if the `ignore_av` column is missing from `service_types`; it then uses the value sent by the page.

To rotate the token later, make a new fine-grained token and run `supabase secrets set GITHUB_TOKEN=... GITHUB_REPO=wvaughansc/worship-scheduler --project-ref <project-ref>` again. No page change is needed.

## 5c. Live plans on page open (one time): the `month-plans` Edge Function

The Schedule tab loads a month's Planning Center plans live through a second Edge Function, `month-plans`. Without it the page still works: it shows the saved `schedule_plans` row, or the "not refreshed" hint when the month has never been synced. The workflow is now only for folder data (folders, roster, positions, people), rules and past months.

1. Deploy the function. In a terminal on your computer (Supabase CLI installed and signed in):
   ```bash
   cd <this repo folder>
   supabase functions deploy month-plans --project-ref <project-ref>
   ```
   (Or in the Supabase dashboard: **Edge Functions -> Deploy a new function** and upload the folder `supabase/functions/month-plans` together with `supabase/functions/_shared`.)
2. Set the Planning Center secrets on the function. Use the same values as the GitHub Actions secrets `PCO_CLIENT_ID` and `PCO_CLIENT_SECRET` (from `wvaughansc/notion-sync`). Redeploy `month-plans` after Round 9: it now retries Planning Center rate limits and never saves partial plans.
   ```bash
   supabase secrets set PCO_CLIENT_ID=<same value> PCO_CLIENT_SECRET=<same value> --project-ref <project-ref>
   ```
   | Secret name | Value |
   | --- | --- |
   | `PCO_CLIENT_ID` | Same value as the GitHub Actions secret `PCO_CLIENT_ID`. |
   | `PCO_CLIENT_SECRET` | Same value as the GitHub Actions secret `PCO_CLIENT_SECRET`. |
   | `SUPABASE_URL` | Provided by Supabase automatically. |
   | `SUPABASE_ANON_KEY` | Provided by Supabase automatically. |
   | `SUPABASE_SERVICE_ROLE_KEY` | Provided by Supabase automatically. Server-side only. |
3. SQL: no new table or column is needed. `schedule_plans` already has `folder_id`, `month`, `plans` and `synced_at`, with primary key `(folder_id, month)`. Re-run `sql/schema.sql` once (it is safe to run more than once) so the service role grant on `schedule_plans` and `allowlist` is in place. If the function reports it cannot save plans, run `sql/fix_service_role_grants.sql` too.
4. Test: sign in as any active leader (viewer is enough), open the Schedule tab, and pick a month that was never synced (for example December 2026). The box shows "Loading plans from Planning Center..." and then that month's plans. Reload the page: it should not refetch for 10 minutes.

To rotate the Planning Center secret later, run `supabase secrets set PCO_CLIENT_ID=... PCO_CLIENT_SECRET=... --project-ref <project-ref>` again and update the GitHub Actions secret too. No page change is needed.

## 5d. Push to Planning Center (one time): the `push-pco` Edge Function

The **Push to PCO** button on a saved proposal needs a third Edge Function, `push-pco`. Without it the page still works and Push to PCO shows "Pushing to Planning Center is not set up yet. Ask your admin to check setup." This is the only function that writes to Planning Center.

1. Run `sql/schema.sql` again in the Supabase SQL Editor (safe to run more than once). It adds `pushed_at` and `push_summary` to `schedules` and the service role grants the function needs.
2. Deploy the function. In a terminal on your computer (Supabase CLI installed and signed in):
   ```bash
   cd <this repo folder>
   supabase functions deploy push-pco --project-ref <project-ref>
   ```
   (Or in the Supabase dashboard: **Edge Functions -> Deploy a new function**, name it `push-pco`, and paste the single file `supabase/functions/push-pco/standalone.ts`.)
3. Secrets: use the **same** `PCO_CLIENT_ID` and `PCO_CLIENT_SECRET` that `month-plans` already has (step 5c). No new secret is needed. `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically. A Planning Center Personal Access Token acts as the user who created it, so that user must have scheduling permission in Planning Center for the Greer service type. If Push to PCO says "Planning Center did not allow the change", create a Personal Access Token from a Planning Center user who can schedule teams in Services, then update the secrets:
   ```bash
   supabase secrets set PCO_CLIENT_ID=<new value> PCO_CLIENT_SECRET=<new value> --project-ref <project-ref>
   ```
   (Update the GitHub Actions secrets too, so sync and month-plans keep working.)
4. Test: sign in as an editor on your home folder, open a month with a saved proposal, make any changes and press **Save changes**, then press **Push to PCO**. If a name matches more than one Planning Center person, pick the right person in the popup (or leave it as Skip). Confirm the prompt: it lists every person with their plan date beside them. The result box shows added, already there and skipped with names and reasons; the proposal then shows "Pushed to Planning Center" with the date and time. Pushing never sends request emails: open Planning Center and send the scheduling emails there. After a push that added people, press **Undo push** to remove only the people that push added; the confirm lists who will be removed. Undo clears the pushed marker when nothing is left to remove.
5. Guard rails: only editors can push, only to a folder on the same campus as their home folder (Greer), and never for a past month (compared with the current month in America/New_York). The month picker uses `min` set to the current month, so past months cannot be picked; a past link is ignored and a past month typed in shows "You can't pick a past month. Check the year." The function still refuses a past month with "You can't push a past month. Check the year." and makes no Planning Center call. The month picker shows the chosen month in plain words (for example, "March 2027"). Push never removes or changes existing people; only **Undo push** removes, and only the team member ids saved by the last push. **Delete proposal** needs no function; it deletes the saved proposal row with the editor's own sign-in.

## 6. Turn on GitHub Pages

1. Repo `wvaughansc/worship-scheduler` -> **Settings -> Pages**.
2. **Source**: **Deploy from a branch**. **Branch**: `main`, folder `/ (root)`. **Save**.
3. After a minute the page is at `https://wvaughansc.github.io/worship-scheduler/`.
   - If you prefer GitHub Actions for Pages, choose **GitHub Actions** instead; no extra workflow is required for the branch option.

## 7. First run

1. Repo -> **Actions -> Worship schedule -> Run workflow**.
   - `month`: leave blank (next month) or enter `YYYY-MM`.
   - `folder`: leave blank (all enabled folders) or enter a service type id or part of its name (e.g. `Greer`).
   - `build`: leave **off** for a normal refresh. The run reads Planning Center plans, blockouts and assignments and saves the month's plans to `schedule_plans`, but writes no proposal. Turn it on only when you want the workflow to build and save a proposal.
2. First run:
   - Pulls all Planning Center service types into `service_types` as folders. Only the Greer adult folder (name like Greer 9am & 11am, Greer Adult Worship) is turned on; all others start off.
   - Snapshots all Planning Center people into `pco_people`.
   - Builds the roster for each target folder from the people on its Planning Center teams only. The full Planning Center people list is saved to `pco_people` for the rules search box, not as the roster.
   - Seeds Greer rules for the Greer adult folder (see README); other folders get an empty rules file (default: at most once a month, no back-to-back).
   - Upgrades stored rules from `schemaVersion` 1 to 2 when needed (and applies the new Greer seed values where the stored value still matches the old seed).
   - Saves that month's Planning Center plans to `schedule_plans` (so the app can show "In Planning Center" before a proposal exists and in the same schedule box after).
   - Seeds `ignore_av = true` on a new `Greer 9am & 11am Service` folder only. The SQL in `sql/schema.sql` adds the column and seeds an existing Greer folder once; run it before building so the AV filter applies to that folder.
   - Reads all Planning Center folders and every service type's parent folder, and stores `folder_id`, `folder_name`, `folder_path` and `pco_campus` on each service type (service types with no folder get empty strings).
   - Writes the month's proposal to `schedules` only when `build` is on (or the Run button dispatches the workflow with `build: true`); any replaced proposal is kept in `schedule_history`. A normal run leaves saved proposals as they are.
   - Re-run the workflow once after this update so the folder paths fill in. Until then the app falls back to the old name-prefix grouping.
3. If the Action fails, open the run log. The usual causes are a missing secret or a Supabase URL/key mismatch.

## 8. Sign in and finish setup in the app

1. Open `https://wvaughansc.github.io/worship-scheduler/` and click **Sign in with Google** with the allowlisted email.
2. Open the **Access** tab (admin only):
   - Turn on the folders you want the Action to build (Students, Forge, ...).
   - Folders are shown in the Planning Center folder tree (campus folders at the top, subfolders inside, then service types) with expand/collapse. Each service type has a campus field: it is a fallback for ordering and for folders Planning Center has no campus on; leave it blank to use Planning Center (or the name prefix for old rows).
   - Each service type also has an **Ignore AV** checkbox (now driven by each folder's AV-category positions, seeded from the old Audio/Video/Lights list). It is on for Greer 9am & 11am Service after the SQL is run. Turn it on for any folder where another team schedules AV; leave it off for folders that schedule AV themselves.
   - Add each worship leader's email: role Editor or Viewer, tick the folder nodes or individual service types they can see (a folder checkbox ticks or clears every service type under it, including subfolders; a partial mark shows when only some are ticked), choose their home folder, press **Save** on their row. Editors can change rules and save schedule edits only in their home folder; other folders open read-only. Viewers are read-only everywhere.
3. Open the **Rules** tab for a folder. Under **Position categories**, review the AV / Band / Other guesses for every position Planning Center returns (team names like Band, Vocals and Audio/Visual give the first guess; clear position names give the next guess). Change any row and press **Save categories**. The page uses the saved categories right away for Show AV positions and live checks, and the next Run or sync build uses them. New Planning Center positions appear on the next load as Other if there is no guess. Then review or change rules, or click **Start with AI** to copy the prompt plus the current rules file. Paste the AI's JSON answer into **Import rules -> Check file -> Confirm and save**. Run the Action once after this update (step 7, `build` off) to fill `service_types.position_teams` and auto-fill `position_categories` for the enabled folders.
4. Run the Action again with the new folder enabled (leave `build` off) to refresh its Planning Center data, roster and rules. The Schedule tab then loads the month's plans live from Planning Center when you open it (through the `month-plans` function from step 5c), so you can look at any month without running the workflow first. To get a proposal, press **Run** in the Schedule tab for that folder and month, or run the workflow by hand with `build` on. Deploy `month-plans` once (step 5c); if you have not already done so, redeploy `run-schedule` once with `supabase functions deploy run-schedule --project-ref <project-ref>`.
5. Check the busy mask and recovery: press **Run** and check the full-screen mask says "Building the schedule…", the buttons are disabled, and it finishes with "Schedule built." On a phone or browser, press **Push to PCO** and leave the page during the mask, then come back. The page should show the mask again and then the normal push result, or the plain "last action may have finished" note with refreshed data. A saved running flag older than three minutes clears with the same note. No setup error should appear. Turn on reduced motion in the device settings and check the mask shows the text without a spinning circle. Deploying the page files and redeploying `push-pco` is not needed for this change; the static page update is enough.

## Notes

- The scheduled run on the 20th refreshes next month's Planning Center data and plans for every enabled folder. It does not build proposals; a leader presses **Run** when they want one.
- Normal page views fetch the month's plans live through `month-plans` (cached up to 10 minutes in `schedule_plans`). The workflow is still needed for folder data, rules and past months.
- The Action never writes to Planning Center. The page and functions only write to Planning Center through the **Push to PCO** button and the `push-pco` Edge Function (adds people to plan positions with a prepared notification; no emails are sent).
- To rotate the Supabase service role key, update the `SUPABASE_SERVICE_ROLE_KEY` secret and the anon key in `js/config.js` if you also rotate the anon key.
