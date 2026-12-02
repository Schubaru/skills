// Dev mode — where a batch of design edits waits for an agent.
//
// Three stages, none of them git. A DRAFT is every edit made on the canvas, kept in this
// browser (edits.ts) so a reload in a meeting loses nothing. "Queue N edits" writes the
// draft to Supabase (`design_edits`, supabase/design-edits.sql) as a PENDING row: the QUEUE,
// shared, readable by anyone through the login gate, and waiting for no one in particular.
// Whenever someone next runs `/don-star commit design edits` (the don-star skill's references/don-star commit design edits.md), every
// pending batch becomes a commit on that branch. Nothing in the browser waits on that.
// Offline (no Supabase env), the batch is copied to the clipboard as the same JSON, which the
// skill also accepts pasted, and the draft stays put until the reviewer clears it.

import { nanoid } from "nanoid";
import { getSupabase, isRemoteConfigured } from "../auth/client";
import type { DesignEdit } from "./edits";

export type EditBatch = {
  id: string;
  project_slug: string | null;
  author: string | null;
  /** Where the batch was made — the board URL, so the commit can link back. */
  board: string;
  edits: DesignEdit[];
};

export type CommitResult = { via: "supabase"; id: string } | { via: "clipboard"; id: string } | { via: "error"; message: string };

export function buildBatch(edits: DesignEdit[]): EditBatch {
  const params = new URLSearchParams(window.location.search);
  return {
    id: nanoid(8),
    project_slug: params.get("project"),
    author: null,
    board: window.location.href,
    edits,
  };
}

/** The command the reviewer runs in Claude Code to land a batch. */
export function commandFor(batchId: string): string {
  return `/don-star commit design edits ${batchId}`;
}

export type PendingBatch = { id: string; author_email: string | null; created_at: string; count: number };

/** The queue: batches written and not yet committed, newest first. Null offline or on error. */
export async function listPending(): Promise<PendingBatch[] | null> {
  const client = isRemoteConfigured() ? getSupabase() : null;
  if (!client) return null;
  const { data, error } = await client.from("design_edits").select("id, author_email, created_at, edits").eq("status", "pending").order("created_at", { ascending: false }).limit(20);
  if (error || !data) return null;
  return data.map((r) => ({ id: r.id as string, author_email: (r.author_email as string | null) ?? null, created_at: r.created_at as string, count: Array.isArray(r.edits) ? r.edits.length : 0 }));
}

export async function commitBatch(batch: EditBatch): Promise<CommitResult> {
  const client = isRemoteConfigured() ? getSupabase() : null;
  if (!client) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(batch, null, 2));
      return { via: "clipboard", id: batch.id };
    } catch {
      return { via: "error", message: "Couldn't reach the clipboard." };
    }
  }
  const { data } = await client.auth.getUser();
  const email = data.user?.email ?? null;
  const { error } = await client.from("design_edits").insert({
    id: batch.id,
    project_slug: batch.project_slug,
    author_email: email,
    board: batch.board,
    edits: batch.edits,
    status: "pending",
  });
  if (error) return { via: "error", message: error.message };
  return { via: "supabase", id: batch.id };
}
