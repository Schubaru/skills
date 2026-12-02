-- Design edits (2026-10-13): batches the board's Design tool commits, waiting for Claude.
--
-- A row is one press of "Commit N edits" on the review board (src/dev/tray.tsx): every edit
-- made on the canvas since the last press, as the source element it lands on and the Tailwind
-- class delta that will replace what the element wears. Nothing here touches git — the
-- `/don-star commit design edits` skill (the don-star skill's references/don-star commit design edits.md) reads the pending rows,
-- rewrites the source, commits on the current branch, pushes, and marks the row committed with
-- the sha. Lovable's edit-becomes-code, with the agent in the loop.
--
-- Apply in the Supabase SQL editor, or: supabase db execute -f supabase/design-edits.sql

create table if not exists public.design_edits (
  id text primary key,
  project_slug text,
  author_email text,
  -- The board URL the batch was made on, so a commit can link back to the screen.
  board text,
  -- [{ id, at, scope, component, element, screen, prop, label, from, to, css, remove, add, at_ms }]
  -- — see DesignEdit in src/dev/edits.ts.
  edits jsonb not null default '[]'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'committed', 'dismissed')),
  -- Filled by the skill when the batch lands.
  sha text,
  note text,
  created_at timestamptz not null default now(),
  committed_at timestamptz
);

create index if not exists design_edits_status_idx on public.design_edits (status, created_at);

alter table public.design_edits enable row level security;

drop policy if exists "design_edits_select" on public.design_edits;
drop policy if exists "design_edits_insert" on public.design_edits;
drop policy if exists "design_edits_update" on public.design_edits;

-- Anyone through the login gate may queue a batch and see the queue; the skill writes
-- status/sha with the service role, which bypasses these.
create policy "design_edits_select"
  on public.design_edits for select to authenticated
  using (true);

create policy "design_edits_insert"
  on public.design_edits for insert to authenticated
  with check (true);

create policy "design_edits_update"
  on public.design_edits for update to authenticated
  using (true)
  with check (true);
