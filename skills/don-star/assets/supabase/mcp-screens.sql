-- The hosted MCP's data, and the wall around it.
--
-- A person's coding agent signs in AS THAT PERSON through Supabase's OAuth 2.1
-- server (the consent screen is /oauth/consent) and reads board screens through
-- api/mcp.ts. Two rules, both enforced here rather than in the endpoint:
--
--   1. AN AGENT SEES WHAT ITS PERSON SEES. `mcp_screens` holds one row per
--      (project, screen, device), written by the snapshot job
--      (scripts/mcp-snapshots.ts, run by scripts/build-shots.ts). Its RLS runs can_access_project(), the
--      board's own rule, so a domain grant, an email grant or admin carries
--      over unchanged, and a revoked grant ends access on the next call.
--
--   2. AN AGENT SEES NOTHING ELSE. An OAuth access token is a full Supabase user
--      token plus a `client_id` claim: without this file it could read the
--      board's comments, statuses, events, people and flow docs straight from
--      PostgREST. So every OAuth token is fenced to `mcp_screens` and the
--      `mcp-snapshots` bucket, three ways:
--        C. a RESTRICTIVE policy on every board table (covers PostgREST AND
--           realtime, which reads through RLS),
--        D. a PostgREST pre-request guard (covers the security-definer RPCs,
--           which bypass RLS: share_project, my_folders, folder_members...),
--        E. a restrictive storage policy (only the snapshot bucket).
--      A browser session has no `client_id` claim, so none of this touches the
--      board. The gate (middleware.ts) separately refuses to mint a gate cookie
--      from an OAuth token.
--
-- ⚠ SHARED PROJECT. `your Supabase project` may also host other apps' tables.
--   C names our tables explicitly; D and E apply project-wide but only ever to
--   OAuth tokens, and the OAuth server exists for this MCP alone. If another app
--   on this project ever needs OAuth, widen the allowlist in D, don't drop it.
--   `pgrst.db_pre_request` is one setting per project: check it is unset (or
--   ours) before re-running D.
--
-- ── Manual steps (dashboard) ────────────────────────────────────────────────
-- 1. Authentication → OAuth Server: enable; Authorization Path `/oauth/consent`;
--    enable Dynamic Client Registration (MCP clients register themselves).
-- 2. Authentication → URL Configuration: Site URL must be the deployed preview
--    origin (the consent screen is Site URL + path).
-- 3. GitHub secrets SHOTS_SUPABASE_URL / SHOTS_SERVICE_KEY already exist (the
--    review-shots job); the MCP snapshot job reuses them.

-- === A. The rows ============================================================

create table if not exists public.mcp_screens (
  project_slug text not null,
  screen_id text not null,
  device text not null check (device in ('desktop', 'mobile')),
  page_title text not null,
  flow_title text not null,
  flow_section text,
  title text not null,
  route text not null,
  viewport_w int not null,
  viewport_h int not null,
  -- Object name (no extension) in the mcp-snapshots bucket. Content-addressed:
  -- boards framing the same route at the same size share it.
  snapshot text not null,
  -- assets/<sha>.<ext> objects the snapshot references.
  assets text[] not null default '{}',
  run_id text not null,
  -- Board order within the project (page, flow, screen as authored).
  position int not null default 0,
  primary key (project_slug, screen_id, device)
);

create index if not exists mcp_screens_snapshot on public.mcp_screens (snapshot);
create index if not exists mcp_screens_assets on public.mcp_screens using gin (assets);

alter table public.mcp_screens enable row level security;

drop policy if exists "mcp_screens_select" on public.mcp_screens;
create policy "mcp_screens_select" on public.mcp_screens
  for select to authenticated
  using (public.can_access_project(coalesce(auth.jwt()->>'email', ''), project_slug));

-- Read-only for people; only the snapshot job (service role) writes.
revoke all on public.mcp_screens from anon, authenticated;
grant select on public.mcp_screens to authenticated;

-- === B. The bucket ===========================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'mcp-snapshots', 'mcp-snapshots', false, 10485760,
  array['application/json', 'image/webp', 'image/png', 'image/jpeg', 'image/svg+xml', 'image/gif',
        'image/avif', 'font/woff2', 'font/woff', 'video/mp4', 'application/octet-stream']
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- An object is readable when a row the caller can see points at it: the
-- snapshot itself (<name>.json / .webp / .assets.json) or one of its assets.
drop policy if exists "mcp snapshots follow mcp_screens" on storage.objects;
create policy "mcp snapshots follow mcp_screens" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'mcp-snapshots'
    and exists (
      select 1 from public.mcp_screens s
      where s.snapshot = split_part(objects.name, '.', 1)
         or objects.name = any (s.assets)
    )
  );

-- === C. OAuth tokens off the board tables ===================================

do $$
declare t text;
begin
  foreach t in array array[
    'access_requests', 'access_rules', 'flow_docs', 'folder_access', 'project_access',
    'project_folder_items', 'project_folders', 'review_events', 'review_notifications',
    'review_notify_config', 'review_notify_prefs', 'review_people', 'review_statuses',
    'review_thread_reads', 'review_threads'
  ] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "no_oauth_clients" on public.%I', t);
    execute format(
      'create policy "no_oauth_clients" on public.%I as restrictive for all to authenticated '
      'using ((auth.jwt()->>''client_id'') is null) with check ((auth.jwt()->>''client_id'') is null)', t);
  end loop;
end $$;

-- === D. OAuth tokens off everything else PostgREST serves ===================

-- Runs before every PostgREST request. A token WITHOUT a client_id (a browser
-- session, the service role, anon) passes untouched. A token WITH one may only
-- read mcp_screens. ⚠ Keep this function trivially safe: an exception here for
-- an ordinary request would take down the REST API for the whole project.
create or replace function public.oauth_client_guard()
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  claims jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
  req_path text := coalesce(current_setting('request.path', true), '');
  req_method text := coalesce(current_setting('request.method', true), '');
begin
  if coalesce(claims->>'client_id', '') = '' then
    return;
  end if;
  if req_method in ('GET', 'HEAD') and req_path like '%/mcp_screens' then
    return;
  end if;
  raise insufficient_privilege using message = 'This token can only read screens through the MCP.';
end;
$$;

grant execute on function public.oauth_client_guard() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.oauth_client_guard';
notify pgrst, 'reload config';

-- === E. OAuth tokens off every other bucket ==================================

drop policy if exists "no_oauth_clients_outside_mcp" on storage.objects;
create policy "no_oauth_clients_outside_mcp" on storage.objects
  as restrictive for all to authenticated
  using ((auth.jwt()->>'client_id') is null or bucket_id = 'mcp-snapshots')
  with check ((auth.jwt()->>'client_id') is null);
