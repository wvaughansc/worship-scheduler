# Worship Scheduler

Multi-campus worship scheduling app for church worship teams. Each Planning Center **service type** is a schedulable **folder**. Leaders sign in with Google, see only the folders on their allowlist, edit a folder's rules with fixed choices, and review a monthly **proposal** built from Planning Center plans, blockouts and other-service assignments.

The app is read-only toward Planning Center except for one action: an editor can press **Push to PCO** on a saved proposal to add its people to their plan positions. Pushing never sends request emails; the leader sends those from Planning Center. All other paths (sync, live plans, Run) never write to Planning Center.

- Public page: `https://wvaughansc.github.io/worship-scheduler/` (nothing loads until Google sign-in and the allowlist check)
- Setup: see [SETUP.md](SETUP.md)

## How it fits together

```
index.html, js/            static page on GitHub Pages (no build step)
  js/config.js             Supabase URL + anon key (safe to commit)
  js/supabase.js           Google OAuth (Supabase Auth) + PostgREST client
  js/app.js                Schedule, Rules, History, Access tabs
engine/                    shared rules + scheduling engine (browser and Node)
  engine/rules-format.js   ONE place that defines the rules file format
  engine/rules.js          Greer rules, new-folder defaults, strict validator, diff
  engine/engine.js         context, solver, checker, proposal output, live re-check
  engine/ai-prompt.js      "Start with AI" prompt text (one place)
  engine/rules-view.js     Rules tab people list (team roster only) and search helpers
  engine/schedule-view.js  Schedule tab helpers: one schedule box, shared schedule table model, Run permission, plain status text
  engine/av.js             fallback AV position list (Audio, Video, Lights, Media, Stream, Director, Resource Download) and AV name matching
  engine/categories.js     position categories (AV, Band, Other) per folder, guesses from Planning Center teams and names, category helpers
  engine/campus.js         folder tree from stored rows (Access tab, allowlist, pickers) + legacy campus fallback
  engine/folders.js        Planning Center folders -> stored folder id, name, path and campus per service type
  engine/dates.js          date helpers (America/New_York)
scripts/                   GitHub Action (Node 20, no dependencies)
  scripts/pco.mjs          read-only Planning Center client
  scripts/sync.mjs         pull PCO into Supabase; build proposals only when asked
sql/schema.sql             Supabase tables, row level security, history triggers, first allowlist row
supabase/functions/run-schedule/  Edge Function: starts a build for the Run button and reports status
supabase/functions/month-plans/   Edge Function: loads one folder's Planning Center plans for one month on page open
supabase/functions/_shared/       shared code: plan mapping (sync + month-plans) and month-plans core
.github/workflows/schedule.yml   monthly + manual Action (folder data, rules, past months)
tests/                     engine, validator, Greer rule and Schedule tab tests (npm test)
```

## Data model (Supabase)

| Table | Purpose |
| --- | --- |
| `service_types` | Folders (Planning Center service types): `id` = PCO service type id, `name`, `enabled`, `roster` (JSON, team roster from the people on the service type's teams in Planning Center only), `positions` (JSON), `position_teams` (JSON map of position name to Planning Center team names, from `/teams` and `/team_positions`), `last_synced_at`, `folder_id`, `folder_name`, `folder_path` (for example `Greer / Adult Worship`), `pco_campus` (from the Planning Center folder's campus relationship), `campus` (admin override, fallback only) and `ignore_av` (ignore AV-category positions for this folder, default false). |
| `position_categories` | Position categories per folder (`folder_id` -> `categories` JSON, for example `{"Audio": "av", "Drums": "band", "Host": "other"}`), `updated_at`, `updated_by`. Read for allowed folders; written by editors in the Rules tab and by the sync (auto guesses for new positions). |
| `allowlist` | `email` (lowercase), `role` (`editor` or `viewer`), `is_admin`, `folders` (text[] of service type ids), `home_folder`, `active`. |
| `pco_people` | Snapshot of every Planning Center person, for the rules "add person" search only. It is never used as the roster or for scheduling. |
| `rules` | Current rules file per folder (`folder_id` -> JSON), `version`, `updated_by`, `updated_at`. |
| `rules_history` | Previous rules versions; a trigger keeps the last 10 per folder. |
| `schedules` | Monthly proposal per folder (`folder_id`, `month`), `data` (JSON), optional `manual_edits` saved by editors. |
| `schedule_plans` | That month's Planning Center plans per folder (`folder_id`, `month`, `plans` JSON, `synced_at`), written by the Action and by the `month-plans` Edge Function when the page opens a month. The Schedule tab shows Planning Center's current plan before a proposal exists and in the same box after. |
| `schedule_history` | Previous proposals per folder and month; a trigger keeps the last 10 whenever a proposal is replaced (new build, restore or reset). |

**Security.** Row level security is the gate. A signed-in user can read only their own allowlist row. Reading a folder's rules, history, schedules or roster requires an active allowlist row with that folder (or admin). Writing requires `role = 'editor'` with that folder (or admin), and the page only offers editing on the user's home folder. The GitHub Action uses the Supabase service role key (stored only as a GitHub Actions secret). The Planning Center secrets live only in GitHub Actions secrets and Supabase Edge Function secrets. Nothing secret is in this repository.

## Rules file per folder

Rules belong to one service type. Students/Forge has its own file, fully separate from Sunday morning. No cross-folder counting is done. The app-wide default for a new folder is **at most once a month**, and leaders set exceptions per person.

The exact format is defined in `engine/rules-format.js` and is described in plain text to the AI by `engine/ai-prompt.js`. The current format is **`schemaVersion`: 2**. Files with `schemaVersion` 1 are rejected on import (the error names the expected version). Rules already stored in Supabase are migrated on load and on each Action run: only the version is bumped, plus the new Greer seed values where the stored value still matches the old v1 Greer seed (vocals `no_limit` -> `twice_a_month`, Will's `defaultPosition`, Scott's `ignoreOtherAssignments: ["Cabin"]`, Max's replacement and person cap 5); any leader edit is kept. In short:

- `defaults`: `{ "frequency": "once_a_month", "noBackToBack": true }`
- `people`: one object per person with fixed fields:
  - `frequency`: `every_week`, `every_other_week`, `once_a_month`, `twice_a_month`, `never`, `no_limit`
  - `maxPerMonth`: whole number 1-10 or null (optional extra cap; overrides the frequency cap)
  - `priority`: true/false (schedule first)
  - `exemptRest`: true/false (exempt from the rest / back-to-back rule)
  - `defaultPosition`: optional position name. The engine strongly prefers this person in that position and avoids putting them in another position unless needed; an off-position assignment is flagged for attention.
  - `ignoreOtherAssignments`: optional array of text matches (for example `["Cabin"]`), matched case-insensitively against an assignment's team or position name in another service. Matching assignments are skipped in the availability/conflict check, never shown as conflicts or other commitments, and not counted in previous-month workload for this folder.
  - `cannotShareSundayWith`: array of names
  - `positions`: optional override, normally omitted (uses the Planning Center team positions)
  - `onTeam`: informational, false for someone picked by search who is not on the team yet
  - `note`: optional free text, **ignored by the scheduler**
- `pairs`: `{ "people": ["A", "B"], "rule": "never_together" | "last_resort" }`
- `positionRules`: `{ "rule": "never_same_sunday", "positions": ["Electric Guitar", "Strings"] }`
- `replacements`: `{ "for": "Will Vaughan", "by": "Max Borden", "position": "Worship Leader", "when": "when_available", "maxPerMonth": 5 }` (limit 1-10; editable in the Rules tab)
- `preferences`: soft `avoid`/`prefer` per person and position.

Anything the validator does not recognize (unknown field, person, position or value, wrong folder id) is rejected. The import box shows a diff and saves only after the leader confirms.

### Greer rules carried over from `notion-sync`

Seeded automatically the first time the Action builds the Greer adult folder (or any folder name that looks like Greer 9am/11am/Adult and not Students/Forge/Kids/Youth):

- Will Vaughan: every week, schedule first, exempt from rest rules, `defaultPosition` Worship Leader
- Todd Singletary: every week, schedule first, exempt from rest rules, host
- Tony White: every other week
- Keegan Davis: once a month
- Chris Davis and Jenn Davis: never together except last resort (pair rule `last_resort`)
- Tyler King and Laura Lynn King: never together (pair rule `never_together`)
- Brittany Saunders: at most twice a month (`maxPerMonth: 2`)
- Electric Guitar and Strings: never in the same service (`positionRule`)
- Max Borden: replaces Will Vaughan as Worship Leader when available, up to 5 services a month (`replacement` rule, `maxPerMonth: 5`); his own rule is `no_limit` with `maxPerMonth: 5` so the replacement can be used. His Planning Center blockouts still keep him off blocked dates.
- Scott Lundin: `ignoreOtherAssignments: ["Cabin"]` so his Cabin assignment is not treated as a conflict or counted in previous-month workload
- Vocalists: `twice_a_month` (up to 2 services a month)
- No back-to-back services (default rest rule)
- Soft preferences: Garrett DuBose avoid Bass Guitar; Scott Lundin avoid Drums, prefer Bass Guitar

## GitHub Action

`.github/workflows/schedule.yml` runs:

- On demand: **Actions -> Worship schedule -> Run workflow**, optional `month` (`YYYY-MM`), `folder` (service type id or part of the name; blank = all enabled folders) and `build` (off by default).
- Monthly on the 20th at 14:00 UTC: next month, all enabled folders, refresh only.

Each run refreshes data: it lists service types and all Planning Center folders (`GET /folders`, paginated) and works out every service type's parent folder, full folder path (for example `Greer / Adult Worship`) and campus (from the folder's campus relationship; fallback `GET /folders/{id}/service_types` when the parent link is missing), stores them on `service_types`, builds the folder tree once and logs the top-level counts, snapshots Planning Center people, builds each target folder's roster and rules (seed Greer or empty rules when missing), reads plans (previous, target, and start of next month), blockouts and other-service assignments, and saves the target month's plans to `schedule_plans`.

A normal run writes **no proposal**. Workflow input `build` defaults to false, so a hand dispatch or the monthly run only refreshes data and `schedule_plans`; existing saved proposals are left alone. When `build` is true, the run also builds each target folder's proposal with its rules and upserts `schedules` (the trigger snapshots the replaced proposal into `schedule_history`, and the manual-edits confirmation still applies). Local runs build only with `--build` or `BUILD=true`.

The workflow is now mainly for folder data (folders, roster, positions, `pco_people`), rules and past months. Normal page views fetch the month's plans live, so a leader does not need to run the workflow to see a month.

### Live plans on page open: `month-plans` Edge Function

When a signed-in leader opens the Schedule tab for a folder and month, the page reads `schedule_plans`. A saved row renders right away, even when it is old. If the row is missing, the box shows "Loading plans from Planning Center..." while it fetches. If the row is older than 10 minutes, the saved plans stay on screen and a small "Updating..." hint shows while the page asks for fresh plans in the background. Double calls for the same folder and month are blocked.

After sign-in, the page quietly fetches plans it may need soon, one month at a time and never more than 2 at once: for the current folder, the previous, current and next month; then for the other folders the leader can see, the current and next month. When the leader changes month, the month before and after are quietly fetched after the visible month is ready. These background fetches show no loading message, skip months that were already fresh or already fetched this visit, stop on sign out, and never create a proposal.

- The function checks the caller's Supabase sign-in token, reads the allowlist with the service role key, and allows any active user who can see that folder (read access is enough; editor is not required).
- It reads that service type's plans for the month from Planning Center read-only, with team members, positions, names and plan times. The plan mapping is shared with `scripts/sync.mjs` (`supabase/functions/_shared/plan-mapping.js`), so rows match what sync writes. Declined people and shadow positions are left out. It uses Basic auth with `PCO_CLIENT_ID` and `PCO_CLIENT_SECRET` directly (no token request). The people list is cached in function memory for 10 minutes, and plan details are fetched in parallel (up to 4 plans at a time).
- It upserts `schedule_plans` for `(folder_id, month)` with `synced_at = now`. An empty month is saved as an empty array, so the page can say there are no plans yet without fetching on every open.
- It retries Planning Center rate limits (429) and other temporary failures a few times. If plan details still fail, it saves nothing and returns a plain failure with a safe detail code (`rate_limited` / `pco_429`, `pco_500`, `save_failed`), so saved plans are never replaced with empty members.
- It returns the plans to the page. It never returns secrets, never builds a proposal and never starts the workflow.
- If the function is not deployed (404) or the network call fails, the page falls back silently to the saved `schedule_plans` row and shows the existing "This month has not been refreshed from Planning Center recently." hint when there is no row. If the call fails for another reason, the page keeps the saved plans and shows a small hint: "Planning Center is busy right now. Saved plans are still shown." for a rate limit, or "Could not load the latest plans from Planning Center." otherwise. A plan refresh problem never replaces the page with a load error; only a real failure to load the visible month shows an error, with the table name and status code for diagnosis.
- Proposals still come only from **Run**. No proposal is ever created on page load.

### Push to Planning Center and delete: `push-pco` Edge Function

A saved proposal has two editor actions in the Proposed view: **Delete proposal** and **Push to PCO**.

- **Delete proposal** asks "Delete this proposal?" and then deletes the folder and month row from `schedules` (the generated proposal and saved manual edits). Planning Center is not touched. `schedule_history` is kept.
- **Push to PCO** adds each person in the saved proposal (saved edits win over the generated proposal) to their position on the matching Planning Center plan, for every plan in the month. Push is add-only: it never removes, moves or changes anyone already on a plan, even when they were taken out of the proposal. Unsaved dropdown changes are saved first.
- When Push is tapped, the page first asks the function to check names (`action: 'check'`, reads only, no writes). Then the confirm popup shows the counts line (for example, "Push 24 people to 3 Greer plans? Requests will still need to go out from Planning Center.") and a short list of every person with their plan date beside them, grouped by date and readable on a phone.
- If two or more Planning Center people have the same name, a popup lists those names with the matching people (name, grade or email, and person id). The leader picks the right person for each name before the confirm. If the leader picks "Skip this person", or cancels the popup, that person is left out and reported as skipped with the reason. The chosen person ids go to the function with the push and are saved in the push summary (`picks`).
- The push calls the `push-pco` Edge Function. The page sends only the folder and month. The function checks the sign-in token and allowlist with the service role key, applies the same editor rule as Run, and allows only the leader's **home campus** (the campus of their home folder). Other campuses get a plain message and can be entered in Planning Center by hand.
- Past months cannot be chosen or pushed. The month picker has `min` set to the current month in America/New_York, so past months such as March 2026 cannot be picked. A past `?month=` link is ignored, and a past month typed into the picker is rejected with "You can't pick a past month. Check the year." The page and the function both compare the chosen month with the current month in America/New_York and answer "You can't push a past month. Check the year." No Planning Center call happens for a past month.
- The month picker shows the chosen month in plain words next to it (for example, "March 2027") and the Schedule tab opens on the next upcoming month. Use the month picker to move a month or a year; check the year before you press Run or Push to PCO.
- The function reads `schedules` with the service role key and builds the assignment list itself (it never accepts plan or person ids from the browser). It skips anyone already on that plan in that position, adds each other person with the Planning Center Services API `POST /service_types/{id}/plans/{id}/team_members` using `prepare_notification: true`, and reports anyone who fails (not on the team, blocked out, not found) without stopping the rest of the push. `prepare_notification: true` marks the assignment as waiting for a scheduling email and does not send one. The function never calls any notification or email endpoint.
- It resolves the person id from the folder roster (then the Planning Center people list) and the team id from the folder's team positions (preferring the team already used for that position on the plan). It never deletes, moves or edits existing assignments.
- After the push it records `pushed_at` and `push_summary` on the `schedules` row. The push summary keeps the picks and an `added_members` list with the plan id, plan team member id, person id, name, date and position for each person this push added. The page shows "Pushed to Planning Center <date>" with the last counts, and the result box lists every skipped person with the date, position and reason. The leader can push again after more changes; people already added are then counted as already there, and the new push replaces the undo record.
- After a push with at least one added person, the proposal shows an **Undo push** button. It asks first, with a list of the people and dates that will be removed, and says that everyone else stays. Undo calls `push-pco` with `action: 'undo'`. The function removes only the plan team members recorded in `added_members` of the last push; it never touches anyone else. If someone was already removed in Planning Center (404), undo says so and counts them as already removed. When nothing is left to remove, undo clears `pushed_at` and `push_summary` (the proposal is no longer marked pushed); if some removals fail, the remaining undo record is kept so Undo push can try again.
- This function is the only code in the app that sends a write (`POST`) to Planning Center. It uses the same `PCO_CLIENT_ID` and `PCO_CLIENT_SECRET` secrets as `month-plans`; a Personal Access Token acts as its owner, so the owner needs scheduling permission in Planning Center for the Greer service type. No secret reaches the page.

The **Run** button in the Schedule tab calls the `run-schedule` Edge Function. Before the request goes out, the page saves a running flag (action, folder, month and start time) in the browser and shows the busy mask. It sends the current AV state with the request: the folder's **Ignore AV** setting and whether **Show AV positions** is ticked. The function verifies the signed-in user, checks the allowlist with the service role key, checks the same editor rule as the app, reads the folder's `ignore_av` value (with a safe fallback when the column is missing), and starts `.github/workflows/schedule.yml` with `build: true` and `ignore_av: true/false` through a fine-grained GitHub token held only in function secrets. The build leaves AV positions out when the folder ignores AV, when the page sent `ignoreAv: true`, or when **Show AV positions** was unchecked. If the run input is blank (for example a hand dispatch), the build uses the folder setting. It returns a run id and reports queued/running/finished plus the conclusion. The page never holds a GitHub token and shows only plain messages. It never creates a proposal on page load. If the function is not deployed, the page says building from the page is not set up yet and asks the admin to check setup.

Local dry run (no Supabase writes):

```bash
PCO_CLIENT_ID=... PCO_CLIENT_SECRET=... node scripts/sync.mjs --month 2026-01 --dry-run --out out
```

Tests:

```bash
npm test
```

## Page behaviour

- **Sign-in.** Google sign-in via Supabase Auth. Not on the allowlist -> sees nothing.
- **Folders.** Home folder opens by default. Other allowed folders can be viewed read-only. Viewers are read-only everywhere. Editors edit their home folder (admins edit all).
- **Schedule tab.** The month picker lives in this tab (the header keeps Folder and Sign out). The selected folder and month has ONE schedule box with one shared table (one column per plan, midweek or Saturday plans are normal rows, several service times on one row):
  - When a proposal exists, the box is titled **Proposed Schedule** and has a two-part switch above the table, **Proposed** / **In Planning Center** (default Proposed). Proposed has per-slot dropdowns that re-check live, Save changes stored as `manual_edits`, Reset to proposal and copy table. In Planning Center shows the same table read-only with what Planning Center has now; declined and shadow entries are hidden and confirmed/unconfirmed is shown.
  - When no proposal exists yet (for example after a normal refresh), the same box is titled **In Planning Center** with the note "Existing plan in Planning Center" and shows the current Planning Center assignments in the same table. The page never creates a proposal by itself. When the month has no plans, the same box says "No plans in Planning Center for this month yet. Create them in Planning Center first, then run the schedule."
  - On open, folder change or month change, the page shows saved plans right away. It asks for fresh plans only when `schedule_plans` has no row or its `synced_at` is older than 10 minutes. A missing row shows "Loading plans from Planning Center..."; a stale row shows a small "Updating..." hint while the saved table stays visible. A failed call keeps the saved plans and shows "Could not load the latest plans from Planning Center." A missing function falls back silently. Nearby months and the leader's other folders are quietly prepared in the background after sign-in and month changes.
  - When the month has never been refreshed from Planning Center (`schedule_plans` has no row for it), the box shows a small hint: "This month has not been refreshed from Planning Center recently."
  - The box is followed by workload summary, violations/exceptions and final recommendation (when a proposal exists). Editors also get a **Run** button that builds or rebuilds the proposal from the page (through the `run-schedule` Edge Function), covers the page with the busy mask ("Building the schedule…"), disables the action buttons, then reloads the month and shows "Schedule built." Run asks for confirmation when the month has saved manual edits. **Previous versions** lists the last 10 replaced proposals and lets editors restore one.
  - In the Proposed view, editors also see **Delete proposal** (confirm "Delete this proposal?"; removes the `schedules` row only, never touches Planning Center) and **Push to PCO** (home campus only and not a past month; confirm first; adds people to their positions on the Planning Center plans, skips people already there, reports failures by name and reason, shows a result summary, and records the push date and time on the proposal).
  - Above the table there is a **Show AV positions** checkbox: off by default when the folder ignores AV, on otherwise. It shows or hides AV-category rows in the table (AV rows in the proposed table come from Planning Center and are read-only). The Run button sends its current state, so the build leaves AV-category roles out when the box is unchecked; it never changes the folder setting. When AV is hidden it says "AV positions hidden for this folder."

### Busy mask and coming back mid-action

While **Run**, **Push to PCO** or **Undo push** is working, a full-screen mask covers the page at once. It has a light dim in the app colours, a spinner and a short plain message: "Building the schedule…", "Checking names…", "Pushing 8 people to Planning Center…" or "Undoing the last push…". A small note asks the leader to keep the page open. The action buttons are disabled, and a guard stops double taps. When the action ends the mask shows a clear finish or error message, and the normal result stays on the page (the built schedule, the push summary with added and skipped names, or the undo summary). With **prefers-reduced-motion** the spinner does not spin; only the text shows. The mask is dark enough to read and the card is phone-sized.

The page saves the running action (which action, folder, month and start time, plus a small before-picture of the schedule row) in the browser before the request goes out. It clears that flag when the action ends, fails or is cancelled. On page load and when the page becomes visible again, the page checks the flag. If the action is still running, the mask stays up with a "Still working" note and the page checks the result: a Run polls its run id, and a Push or Undo checks the schedule row for its new pushed time or undo record. If it finished while the leader was away, the page shows the normal result and refreshes from Supabase. If the result cannot be known (network problem, status check not available, or a saved flag older than three minutes), the page clears the flag, says "The last action may have finished. The schedule and proposal were refreshed." and reloads the month from Supabase. Recovery never shows a "not set up" message. A name check that was cut off by leaving the page clears at once, because it writes nothing; no push was sent from it.

### Position categories (AV, Band, Other)

Each folder has its own editable position categories, stored in `position_categories` in Supabase and shown in the **Rules** tab under **Position categories**. Positions can be **AV**, **Band** or **Other**. AV positions are hidden when Show AV positions is off, and they are left out of the schedule table (both Proposed and In Planning Center), conflict checks, workload counts, rule checks and Greer builds when the folder ignores AV. Band and Other positions stay visible and schedule as normal. Some folders (Greer) have AV scheduled by another team; a folder with **Ignore AV** on omits AV-category positions. Other campuses schedule AV themselves, so the setting is per folder, default off, and seeded ON once for `Greer 9am & 11am Service` only. Other campuses keep including AV unless their own **Ignore AV** is on and their own categories mark the position as AV.

Auto-populate uses the real Planning Center teams first. The sync reads `/service_types/{id}/teams` and `/service_types/{id}/team_positions` and stores the position-to-team names on `service_types.position_teams`. Team names that look AV (Audio/Visual, Audio/Visual 2, Tech, ...) guess **AV**; team names that look like music (Band, Vocals, Band Lead & Vocals, ...) guess **Band**. For Greer, Band and Vocals teams give Band; Audio/Visual teams give AV. Positions with no team match fall back to the clear names in `engine/av.js` (Audio, Video, Lights, Slides, Director, Resource Download, ...) and `engine/categories.js` (Worship Leader, Vocals, Acoustic Guitar, Electric Guitar, Keys, Drums, Bass Guitar, Strings, ...). Anything still unknown is **Other**, so nothing hides silently. Host and Sign Language Interpreter default to Other unless their team says Band or AV.

Every row can be changed and saved per folder; saved categories always win over guesses. The list includes every position Planning Center returns for the folder (teams, service type positions, rules and the month's plans), so a new Planning Center position appears on the next load and is added to the dropdowns even when it is still Other. Changing a category and pressing **Save categories** updates the page view without a full rebuild; the next Run and sync build use the saved categories. Shadow positions (names with "Shadow" in them) are never proposed or kept.

Admins change the folder switch in the **Access** tab Folders table (Ignore AV checkbox on each service type row).
- **Rules tab.** Position categories (AV, Band, Other) with auto guesses and a Save categories button, per-person table built from the folder's team roster only (the people on that service type's team in Planning Center). Extra people do not get a row. Fixed choices for every person, pair rules, position rules, app-wide default, optional advanced replacement rules and preferences, add-person search across all Planning Center people (a person outside the team gets a flagged note to add them to the team in Planning Center; the next sync brings them into the roster and they get a row), **Start with AI** (one copy action with the current rules file plus the full format and people lists: every rule type, field and allowed value, how action/replacement rules match and fire, and three worked JSON examples that pass import), and **Import rules** (check -> diff -> confirm -> save). The scheduling engine uses the same team roster for assignments and workload/rest counts.
- **History tab.** Last 10 versions with who changed what, and restore.
- **Access tab (admin).** Turn folders on/off, edit a folder's campus override, set **Ignore AV** per folder, manage the allowlist (email, role, admin, folders, home folder, active).

### Folder tree

Folders follow the real Planning Center folder tree, not a guess from names. The sync reads Planning Center folders (campus folders at the top, subfolders inside) and stores on each service type `folder_id`, `folder_name`, `folder_path` and `pco_campus`. The page builds the tree from the rows it already loaded, so it makes no extra network calls.

Rules for the tree (in `engine/campus.js`):

- Service types nest under their folder path. The top segment is a campus folder, subfolders nest inside, and service types are the leaves.
- A service type synced with no Planning Center folder goes under **Other**.
- Old rows with no folder fields at all fall back to the earlier name-prefix grouping (`Greer 9am & 11am Service` -> Greer, `Pelham Students` -> Pelham, `9am Service` -> `9am Service`), so existing data keeps working before the next sync.
- `service_types.campus` (admin override) stays as a fallback for ordering and for folders that have no Planning Center campus. Empty means use Planning Center, or the name prefix for old rows.

The tree is used everywhere folders are listed or chosen:

- **Access tab, Folders table:** grouped by the tree with expand/collapse. Every folder node starts collapsed when the page loads, at every level. Ticked folders do not auto-expand. The expanded state stays while the leader stays on the page. Each service type row shows its folder path and the campus override field (placeholder = fallback campus).
- **Access tab, Folders they can see:** the same tree with a checkbox per folder node. It also starts fully collapsed, at every level, even when folders are ticked. Ticking a folder node ticks every service type under it, including subfolders. A node shows checked when all are ticked and a partial mark when only some are. The arrow expands/collapses child nodes and service types.
- **Header Folder picker and home folder dropdown:** nested optgroups in tree order, labelled with the folder path (for example `Greer / Adult Worship`).

Only ticked service types can be chosen as the home folder.
