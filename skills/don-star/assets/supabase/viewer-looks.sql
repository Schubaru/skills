-- The look a person sees (the reviewer 2026-10-21: "make this a default switch set on a
-- per-user basis"). An admin sets Classic or Redesign for one address or a whole domain on
-- Manage access → Users; the app reads my_look() at sign-in and on every load (src/flags.ts
-- adoptLook) and, once a look is set, links can no longer move it. Additive, safe anytime:
-- before it is applied the app reads nothing and behaves as before.

create table if not exists public.viewer_looks (
  -- An address or a domain, lowercase. An address wins over its domain.
  value text primary key,
  look text not null check (look in ('off', 'on')),
  set_by text,
  updated_at timestamptz not null default now()
);

-- Admins read and write every row; nobody else reads the table. A person learns only their
-- own look, through my_look().
alter table public.viewer_looks enable row level security;

drop policy if exists "viewer_looks_admin_all" on public.viewer_looks;
create policy "viewer_looks_admin_all" on public.viewer_looks
  for all to authenticated
  using (public.is_admin(auth.jwt()->>'email'))
  with check (public.is_admin(auth.jwt()->>'email'));

create or replace function public.my_look()
returns text
language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select look from public.viewer_looks
      where value = lower(coalesce(auth.jwt()->>'email', ''))),
    (select look from public.viewer_looks
      where value = lower(split_part(coalesce(auth.jwt()->>'email', ''), '@', 2)))
  );
$$;

revoke execute on function public.my_look() from public, anon;
grant execute on function public.my_look() to authenticated;

-- THE DEFAULT LOOK FOR EVERYONE (the reviewer 2026-10-21: "a global switch somewhere in
-- settings for us admins to be able to make default on or off"). One row, value '*', set on
-- Manage access → Users. It is neither an address nor a domain, so my_look() never matches it;
-- default_look() reads it for any signed-in viewer. The app moves every viewer without a look of
-- their own to it when it changes (src/flags.ts adoptDefaultLook). Additive, safe anytime.
create or replace function public.default_look()
returns text
language sql stable security definer set search_path = public
as $$
  select look from public.viewer_looks where value = '*';
$$;

revoke execute on function public.default_look() from public, anon;
grant execute on function public.default_look() to authenticated;
