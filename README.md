# Grace Church Worship Scheduler

Multi-campus worship scheduling app for Grace Church (Greer, SC). Each Planning Center **service type** is a schedulable **folder**. Leaders sign in with Google, see only the folders on their allowlist, edit a folder's rules with fixed choices, and review a monthly **proposal** built from Planning Center plans, blockouts and other-service assignments.

The app **never writes to Planning Center**. Scheduling output is always a proposal that a leader enters in Planning Center by hand.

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
  engine/dates.js          date helpers (America/New_York)
scripts/                   GitHub Action (Node 20, no dependencies)
  scripts/pco.mjs          read-only Planning Center client
  scripts/sync.mjs         pull PCO, build proposals, write to Supabase
sql/schema.sql             Supabase tables, row level security, history trigger, first allowlist row
.github/workflows/schedule.yml   monthly + manual Action
tests/                     engine, validator and Greer rule tests (npm test)
```

## Data model (Supabase)

| Table | Purpose |
| --- | --- |
| `service_types` | Folders (Planning Center service types): `id` = PCO service type id, `name`, `enabled`, `roster` (JSON, team roster from the people on the service type's teams in Planning Center only), `positions` (JSON), `last_synced_at`. |
| `allowlist` | `email` (lowercase), `role` (`editor` or `viewer`), `is_admin`, `folders` (text[] of service type ids), `home_folder`, `active`. |
| `pco_people` | Snapshot of every Planning Center person, for the rules "add person" search only. It is never used as the roster or for scheduling. |
| `rules` | Current rules file per folder (`folder_id` -> JSON), `version`, `updated_by`, `updated_at`. |
| `rules_history` | Previous rules versions; a trigger keeps the last 10 per folder. |
| `schedules` | Monthly proposal per folder (`folder_id`, `month`), `data` (JSON), optional `manual_edits` saved by editors. |

**Security.** Row level security is the gate. A signed-in user can read only their own allowlist row. Reading a folder's rules, history, schedules or roster requires an active allowlist row with that folder (or admin). Writing requires `role = 'editor'` with that folder (or admin), and the page only offers editing on the user's home folder. The GitHub Action uses the Supabase service role key (stored only as a GitHub Actions secret). The Planning Center secrets live only in GitHub Actions secrets. Nothing secret is in this repository.

## Rules file per folder

Rules belong to one service type. Students/Forge has its own file, fully separate from Sunday morning. No cross-folder counting is done. The app-wide default for a new folder is **at most once a month**, and leaders set exceptions per person.

The exact format is defined in `engine/rules-format.js` and is described in plain text to the AI by `engine/ai-prompt.js`. In short:

- `defaults`: `{ "frequency": "once_a_month", "noBackToBack": true }`
- `people`: one object per person with fixed fields:
  - `frequency`: `every_week`, `every_other_week`, `once_a_month`, `never`, `no_limit`
  - `maxPerMonth`: whole number 1-10 or null (optional extra cap)
  - `priority`: true/false (schedule first)
  - `exemptRest`: true/false (exempt from the rest / back-to-back rule)
  - `cannotShareSundayWith`: array of names
  - `positions`: optional override, normally omitted (uses the Planning Center team positions)
  - `onTeam`: informational, false for someone picked by search who is not on the team yet
  - `note`: optional free text, **ignored by the scheduler**
- `pairs`: `{ "people": ["A", "B"], "rule": "never_together" | "last_resort" }`
- `positionRules`: `{ "rule": "never_same_sunday", "positions": ["Electric Guitar", "Strings"] }`
- `replacements`: `{ "for": "Will Vaughan", "by": "Max Borden", "position": "Worship Leader", "when": "when_available", "maxPerMonth": 1 }`
- `preferences`: soft `avoid`/`prefer` per person and position.

Anything the validator does not recognize (unknown field, person, position or value, wrong folder id) is rejected. The import box shows a diff and saves only after the leader confirms.

### Greer rules carried over from `notion-sync`

Seeded automatically the first time the Action builds the Greer adult folder (or any folder name that looks like Greer 9am/11am/Adult and not Students/Forge/Kids/Youth):

- Will Vaughan: every week, schedule first, exempt from rest rules, default worship leader
- Todd Singletary: every week, schedule first, exempt from rest rules, host
- Tony White: every other week
- Keegan Davis: once a month
- Chris Davis and Jenn Davis: never together except last resort (pair rule `last_resort`)
- Tyler King and Laura Lynn King: never together (pair rule `never_together`)
- Brittany Saunders: at most twice a month (`maxPerMonth: 2`)
- Electric Guitar and Strings: never in the same service (`positionRule`)
- Max Borden replaces Will Vaughan as Worship Leader when available, once a month (`replacement` rule)
- Vocalists: no monthly cap, with the "more than two assignments" review flag
- No back-to-back services (default rest rule)
- Soft preferences: Garrett DuBose avoid Bass Guitar; Scott Lundin avoid Drums, prefer Bass Guitar

## GitHub Action

`.github/workflows/schedule.yml` runs:

- On demand: **Actions -> Worship schedule -> Run workflow**, optional `month` (`YYYY-MM`) and `folder` (service type id or part of the name; blank = all enabled folders).
- Monthly on the 20th at 14:00 UTC: next month, all enabled folders.

Each run: lists service types, snapshots Planning Center people, builds each target folder's roster and rules (seed Greer or empty rules when missing), reads plans (previous, target, and start of next month), blockouts and other-service assignments, builds the proposal with that folder's rules, and upserts `schedules`. If a folder has no plans in the month, it saves a note telling the leader to create the plans in Planning Center first.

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
- **Schedule tab.** Table of the month's plans (one column per plan, midweek or Saturday plans are normal rows), per-slot dropdowns that re-check live, workload summary, violations/exceptions (critical, attention, notes), final recommendation, copy table, and optional Save changes (stored as `manual_edits`; Reset returns to the generated proposal).
- **Rules tab.** Per-person table built from the folder's team roster only (the people on that service type's team in Planning Center). Extra people do not get a row. Fixed choices for every person, pair rules, position rules, app-wide default, optional advanced replacement rules and preferences, add-person search across all Planning Center people (a person outside the team gets a flagged note to add them to the team in Planning Center; the next sync brings them into the roster and they get a row), **Start with AI** (one copy action with the current rules file plus the format and people lists), and **Import rules** (check -> diff -> confirm -> save). The scheduling engine uses the same team roster for assignments and workload/rest counts.
- **History tab.** Last 10 versions with who changed what, and restore.
- **Access tab (admin).** Turn folders on/off, manage the allowlist (email, role, admin, folders, home folder, active).
