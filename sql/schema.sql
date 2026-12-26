-- worship-scheduler: Supabase schema, row level security and versioning.
-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to run again (uses IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS).

create extension if not exists pgcrypto;

-- ---------- Tables ----------

-- Folders = Planning Center service types.
create table if not exists public.service_types (
  id text primary key,
  name text not null default '',
  enabled boolean not null default false,
  sort integer not null default 0,
  campus text not null default '',
  roster jsonb not null default '[]'::jsonb,
  positions jsonb not null default '[]'::jsonb,
  last_synced_at timestamptz,
  created_at timestamptz not null default now()
);

-- Campus override for existing databases (safe to run again).
-- Empty means: use the Planning Center folder campus, or fall back to the
-- service type name prefix when the folder has no campus.
alter table public.service_types add column if not exists campus text not null default '';

-- Planning Center folder tree info, filled by the sync (safe to run again).
-- Rows from before this sync have NULL here and fall back to name prefixes.
-- Empty strings mean the service type is in no Planning Center folder ("Other").
alter table public.service_types add column if not exists folder_id text;
alter table public.service_types add column if not exists folder_name text;
alter table public.service_types add column if not exists folder_path text;
alter table public.service_types add column if not exists pco_campus text;

-- Ignore AV positions (Audio, Video, Lights, Media, Stream) for this folder.
-- Default false. Seeded ON once for "Greer 9am & 11am Service" only.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'service_types' and column_name = 'ignore_av'
  ) then
    alter table public.service_types add column ignore_av boolean not null default false;
    update public.service_types set ignore_av = true where name = 'Greer 9am & 11am Service';
  end if;
end
$$;

-- Planning Center team names per position for this folder, filled by the sync.
-- Example: {"Audio": ["Audio/Visual"], "Drums": ["Band"]}.
alter table public.service_types add column if not exists position_teams jsonb not null default '{}'::jsonb;

-- Position categories per folder: {"Audio": "av", "Drums": "band", "Host": "other"}.
-- Saved in the Rules tab and filled with auto guesses by the sync.
create table if not exists public.position_categories (
  folder_id text primary key references public.service_types(id) on delete cascade,
  categories jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Who may sign in, which folders they can see, and whether they can edit.
create table if not exists public.allowlist (
  email text primary key check (email = lower(email)),
  role text not null default 'viewer' check (role in ('editor', 'viewer')),
  is_admin boolean not null default false,
  folders text[] not null default '{}',
  home_folder text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Snapshot of all Planning Center people, for the "add person" search box.
create table if not exists public.pco_people (
  id text primary key,
  full_name text not null,
  updated_at timestamptz not null default now()
);

-- Current rules file per folder (one JSON file per service type).
create table if not exists public.rules (
  folder_id text primary key references public.service_types(id) on delete cascade,
  rules jsonb not null,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Previous rules versions (the trigger keeps the last 10 per folder).
create table if not exists public.rules_history (
  id bigserial primary key,
  folder_id text not null references public.service_types(id) on delete cascade,
  version integer not null,
  rules jsonb not null,
  changed_by text,
  changed_at timestamptz not null default now()
);
create index if not exists rules_history_folder_idx on public.rules_history (folder_id, changed_at desc, id desc);

-- Monthly proposals per folder, written by the GitHub Action; manual edits saved by editors.
create table if not exists public.schedules (
  folder_id text not null references public.service_types(id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  data jsonb not null,
  generated_at timestamptz not null default now(),
  generated_by text not null default 'github-action',
  manual_edits jsonb,
  updated_at timestamptz not null default now(),
  primary key (folder_id, month)
);

-- Push to Planning Center marker: when a proposal was last pushed and a short
-- summary of what happened. NULL until an editor presses Push to PCO.
alter table public.schedules add column if not exists pushed_at timestamptz;
alter table public.schedules add column if not exists push_summary jsonb;

-- Planning Center plans for each folder and month, so the app can show what
-- Planning Center already has even before a proposal is built.
create table if not exists public.schedule_plans (
  folder_id text not null references public.service_types(id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  plans jsonb not null default '[]'::jsonb,
  synced_at timestamptz not null default now(),
  primary key (folder_id, month)
);

-- Previous proposals per folder and month. The trigger below keeps the last 10
-- versions whenever a proposal is replaced (a new build, a restore or reset).
create table if not exists public.schedule_history (
  id bigserial primary key,
  folder_id text not null references public.service_types(id) on delete cascade,
  month text not null,
  data jsonb not null,
  generated_at timestamptz,
  generated_by text,
  manual_edits jsonb,
  saved_at timestamptz not null default now()
);
create index if not exists schedule_history_folder_idx on public.schedule_history (folder_id, month, id desc);

create or replace function public.schedules_history_snapshot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.schedule_history (folder_id, month, data, generated_at, generated_by, manual_edits)
  values (old.folder_id, old.month, old.data, old.generated_at, old.generated_by, old.manual_edits);

  delete from public.schedule_history h
  where h.folder_id = old.folder_id
    and h.month = old.month
    and h.id not in (
      select h2.id from public.schedule_history h2
      where h2.folder_id = old.folder_id and h2.month = old.month
      order by h2.id desc
      limit 10
    );

  return new;
end;
$$;

drop trigger if exists schedules_history_snapshot on public.schedules;
create trigger schedules_history_snapshot
  before update on public.schedules
  for each row execute function public.schedules_history_snapshot();

-- ---------- Access helper functions ----------
-- SECURITY DEFINER so policies can read the allowlist without recursion.

create or replace function public.current_email()
returns text
language sql
stable
as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''));
$$;

create or replace function public.is_allowlisted()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.allowlist a
    where a.email = lower(coalesce(auth.jwt() ->> 'email', '')) and a.active
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.allowlist a
    where a.email = lower(coalesce(auth.jwt() ->> 'email', '')) and a.active and a.is_admin
  );
$$;

create or replace function public.can_view_folder(folder text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.allowlist a
    where a.email = lower(coalesce(auth.jwt() ->> 'email', ''))
      and a.active
      and (a.is_admin or folder = any(a.folders))
  );
$$;

create or replace function public.can_edit_folder(folder text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.allowlist a
    where a.email = lower(coalesce(auth.jwt() ->> 'email', ''))
      and a.active
      and a.role = 'editor'
      and (a.is_admin or folder = any(a.folders))
  );
$$;

grant execute on function public.current_email() to authenticated, anon;
grant execute on function public.is_allowlisted() to authenticated, anon;
grant execute on function public.is_admin() to authenticated, anon;
grant execute on function public.can_view_folder(text) to authenticated, anon;
grant execute on function public.can_edit_folder(text) to authenticated, anon;

-- ---------- Rules versioning trigger ----------

create or replace function public.rules_versioning()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor text;
begin
  actor := coalesce(
    nullif(new.updated_by, ''),
    nullif(public.current_email(), ''),
    'unknown'
  );

  if tg_op = 'INSERT' then
    if new.version is null or new.version < 1 then new.version := 1; end if;
    new.updated_at := now();
    new.updated_by := actor;
    insert into public.rules_history (folder_id, version, rules, changed_by, changed_at)
    values (new.folder_id, new.version, new.rules, actor, now());
  elsif tg_op = 'UPDATE' then
    if new.rules is distinct from old.rules then
      new.version := coalesce(old.version, 1) + 1;
      new.updated_at := now();
      new.updated_by := actor;
      insert into public.rules_history (folder_id, version, rules, changed_by, changed_at)
      values (old.folder_id, old.version, old.rules, actor, now());
    else
      new.version := old.version;
      new.updated_at := old.updated_at;
      new.updated_by := old.updated_by;
    end if;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    delete from public.rules_history h
    where h.folder_id = new.folder_id
      and h.id not in (
        select h2.id from public.rules_history h2
        where h2.folder_id = new.folder_id
        order by h2.changed_at desc, h2.id desc
        limit 10
      );
  end if;

  return new;
end;
$$;

drop trigger if exists rules_versioning on public.rules;
create trigger rules_versioning
  before insert or update on public.rules
  for each row execute function public.rules_versioning();

-- ---------- Row level security ----------

alter table public.service_types enable row level security;
alter table public.allowlist enable row level security;
alter table public.pco_people enable row level security;
alter table public.rules enable row level security;
alter table public.rules_history enable row level security;
alter table public.position_categories enable row level security;
alter table public.schedules enable row level security;
alter table public.schedule_plans enable row level security;
alter table public.schedule_history enable row level security;

-- service_types
drop policy if exists "service_types view allowed folders" on public.service_types;
create policy "service_types view allowed folders" on public.service_types
  for select to authenticated using (public.can_view_folder(id));

drop policy if exists "service_types admin insert" on public.service_types;
create policy "service_types admin insert" on public.service_types
  for insert to authenticated with check (public.is_admin());

drop policy if exists "service_types admin update" on public.service_types;
create policy "service_types admin update" on public.service_types
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "service_types admin delete" on public.service_types;
create policy "service_types admin delete" on public.service_types
  for delete to authenticated using (public.is_admin());

-- allowlist: a leader can read only their own row; admins can read and change all rows.
drop policy if exists "allowlist read own or admin" on public.allowlist;
create policy "allowlist read own or admin" on public.allowlist
  for select to authenticated using (email = public.current_email() or public.is_admin());

drop policy if exists "allowlist admin insert" on public.allowlist;
create policy "allowlist admin insert" on public.allowlist
  for insert to authenticated with check (public.is_admin());

drop policy if exists "allowlist admin update" on public.allowlist;
create policy "allowlist admin update" on public.allowlist
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "allowlist admin delete" on public.allowlist;
create policy "allowlist admin delete" on public.allowlist
  for delete to authenticated using (public.is_admin());

-- pco_people: read for allowlisted leaders; writes come from the service role only.
drop policy if exists "pco_people read allowlisted" on public.pco_people;
create policy "pco_people read allowlisted" on public.pco_people
  for select to authenticated using (public.is_allowlisted());

-- rules
drop policy if exists "rules view allowed folders" on public.rules;
create policy "rules view allowed folders" on public.rules
  for select to authenticated using (public.can_view_folder(folder_id));

drop policy if exists "rules editor insert" on public.rules;
create policy "rules editor insert" on public.rules
  for insert to authenticated with check (public.can_edit_folder(folder_id));

drop policy if exists "rules editor update" on public.rules;
create policy "rules editor update" on public.rules
  for update to authenticated using (public.can_edit_folder(folder_id)) with check (public.can_edit_folder(folder_id));

drop policy if exists "rules editor delete" on public.rules;
create policy "rules editor delete" on public.rules
  for delete to authenticated using (public.can_edit_folder(folder_id));

-- rules_history: read for allowed folders; written only by the trigger / service role.
drop policy if exists "rules_history view allowed folders" on public.rules_history;
create policy "rules_history view allowed folders" on public.rules_history
  for select to authenticated using (public.can_view_folder(folder_id));

-- position_categories: read for allowed folders; editors and the service role write.
drop policy if exists "position_categories view allowed folders" on public.position_categories;
create policy "position_categories view allowed folders" on public.position_categories
  for select to authenticated using (public.can_view_folder(folder_id));

drop policy if exists "position_categories editor insert" on public.position_categories;
create policy "position_categories editor insert" on public.position_categories
  for insert to authenticated with check (public.can_edit_folder(folder_id));

drop policy if exists "position_categories editor update" on public.position_categories;
create policy "position_categories editor update" on public.position_categories
  for update to authenticated using (public.can_edit_folder(folder_id)) with check (public.can_edit_folder(folder_id));

drop policy if exists "position_categories editor delete" on public.position_categories;
create policy "position_categories editor delete" on public.position_categories
  for delete to authenticated using (public.can_edit_folder(folder_id));

-- schedules
drop policy if exists "schedules view allowed folders" on public.schedules;
create policy "schedules view allowed folders" on public.schedules
  for select to authenticated using (public.can_view_folder(folder_id));

drop policy if exists "schedules editor insert" on public.schedules;
create policy "schedules editor insert" on public.schedules
  for insert to authenticated with check (public.can_edit_folder(folder_id));

drop policy if exists "schedules editor update" on public.schedules;
create policy "schedules editor update" on public.schedules
  for update to authenticated using (public.can_edit_folder(folder_id)) with check (public.can_edit_folder(folder_id));

drop policy if exists "schedules editor delete" on public.schedules;
create policy "schedules editor delete" on public.schedules
  for delete to authenticated using (public.can_edit_folder(folder_id));

-- schedule_plans: read for allowed folders; editors and the service role write.
drop policy if exists "schedule_plans view allowed folders" on public.schedule_plans;
create policy "schedule_plans view allowed folders" on public.schedule_plans
  for select to authenticated using (public.can_view_folder(folder_id));

drop policy if exists "schedule_plans editor insert" on public.schedule_plans;
create policy "schedule_plans editor insert" on public.schedule_plans
  for insert to authenticated with check (public.can_edit_folder(folder_id));

drop policy if exists "schedule_plans editor update" on public.schedule_plans;
create policy "schedule_plans editor update" on public.schedule_plans
  for update to authenticated using (public.can_edit_folder(folder_id)) with check (public.can_edit_folder(folder_id));

drop policy if exists "schedule_plans editor delete" on public.schedule_plans;
create policy "schedule_plans editor delete" on public.schedule_plans
  for delete to authenticated using (public.can_edit_folder(folder_id));

-- schedule_history: read for allowed folders; written only by the trigger / service role.
drop policy if exists "schedule_history view allowed folders" on public.schedule_history;
create policy "schedule_history view allowed folders" on public.schedule_history
  for select to authenticated using (public.can_view_folder(folder_id));

-- ---------- Grants ----------

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.service_types, public.allowlist, public.pco_people, public.rules, public.rules_history, public.position_categories, public.schedules, public.schedule_plans, public.schedule_history to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- The service role reads the allowlist and upserts schedule_plans from Edge Functions.
-- push-pco reads service_types and schedules and marks a proposal as pushed.
grant usage on schema public to service_role;
grant select on public.allowlist to service_role;
grant select on public.service_types to service_role;
grant select, insert, update, delete on public.position_categories to service_role;
grant select, update on public.schedules to service_role;
grant select, insert, update, delete on public.schedule_plans to service_role;

-- ---------- First allowlist entry ----------
-- Will Vaughan is the owner. Change this email if his Planning Center / Google
-- sign-in email is different, then add other leaders from the app (Access tab).

insert into public.allowlist (email, role, is_admin, folders, home_folder, active)
values ('wvaughan@gracechurchsc.org', 'editor', true, '{}', null, true)
on conflict (email) do nothing;
