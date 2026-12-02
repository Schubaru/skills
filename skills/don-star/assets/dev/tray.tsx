// Dev mode — the EDITS TRAY: Lovable's "1 text change · Clear · Send", for design edits.
//
// A small floating piece of UI at the bottom of the stage that counts the edits made on the
// canvas and carries the one CTA, "Queue N edits". Open it and every edit is a line —
// element, property, before → after, and how far it reaches — with an undo on each.
//
// The edits are a draft in this browser until queued (edits.ts), and queueing hands them to
// whoever next runs `/don-star commit design edits` (edits-db.ts): a reviewer in a meeting leaves a batch and
// walks away. The tray never pretends the code has changed before it has, and it never makes
// the clipboard the only way out: offline, the draft stays here after the copy.

import { useCallback, useEffect, useState } from "react";
import { clearEdits, undoEdit, useEdits, type DesignEdit } from "./edits";
import { buildBatch, commandFor, commitBatch, listPending, type CommitResult, type PendingBatch } from "./edits-db";

export function EditsTray() {
  const edits = useEdits();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CommitResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [queue, setQueue] = useState<PendingBatch[] | null>(null);

  const refresh = useCallback(() => void listPending().then(setQueue), []);
  useEffect(() => refresh(), [refresh]);

  const n = edits.length;
  const waiting = queue?.length ?? 0;
  if (!n && !done && !waiting) return null;

  const send = async () => {
    setBusy(true);
    const result = await commitBatch(buildBatch(edits));
    setBusy(false);
    setDone(result);
    // Only the shared queue takes the draft's place. A clipboard copy can be lost before it
    // is pasted, so offline the draft stays until the reviewer clears it.
    if (result.via === "supabase") {
      clearEdits();
      setOpen(false);
      refresh();
    }
  };
  const copy = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1400);
    });
  };
  const queueWords = `${waiting} ${waiting === 1 ? "batch" : "batches"} waiting to commit`;

  if (!n) {
    const queued = done?.via === "supabase";
    const cmd = queued ? commandFor(done.id) : "/don-star commit design edits";
    return (
      <div className="rvdev-tray is-done" role="status">
        <span className="rvdev-tray-dot" aria-hidden />
        <span className="rvdev-tray-text">
          {queued ? (
            <>
              Queued as batch <code>{done.id}</code>. It waits until anyone runs <code>{cmd}</code> in Claude Code
              {waiting > 1 ? ` (${queueWords})` : ""}.
            </>
          ) : done?.via === "error" ? (
            <>Couldn't queue: {done.message}</>
          ) : (
            <>
              {queueWords}. Run <code>{cmd}</code> in Claude Code to land them.
            </>
          )}
        </span>
        <button type="button" className="rvdev-tray-ghost" onClick={() => copy("cmd", cmd)}>
          {copied === "cmd" ? "Copied" : "Copy command"}
        </button>
        {done && (
          <button type="button" className="rvdev-tray-ghost" onClick={() => setDone(null)} aria-label="Dismiss">
            ×
          </button>
        )}
      </div>
    );
  }

  return (
    <div className={open ? "rvdev-tray is-open" : "rvdev-tray"}>
      <div className="rvdev-tray-bar">
        <button
          type="button"
          className="rvdev-tray-count"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          title="Saved in this browser until you queue them"
        >
          <span className="rvdev-tray-badge" key={n}>
            {n}
          </span>
          {n === 1 ? "edit" : "edits"}
          <svg className="rvdev-tray-caret" viewBox="0 0 12 12" width="10" height="10" aria-hidden>
            <path d={open ? "M3 7.5 6 4.5l3 3" : "M3 4.5 6 7.5l3-3"} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          type="button"
          className="rvdev-tray-ghost"
          onClick={() => {
            edits.forEach((e) => undoEdit(e.id));
            setDone(null);
          }}
          title="Undo every edit"
        >
          Clear
        </button>
        <button type="button" className="rvdev-tray-cta" onClick={send} disabled={busy} title="Leave these edits for an agent to commit later. Nothing changes in the code yet.">
          {busy ? "Queueing…" : `Queue ${n} ${n === 1 ? "edit" : "edits"}`}
        </button>
      </div>
      {done && done.via !== "supabase" && (
        <div className="rvdev-tray-note" role="status">
          <span>
            {done.via === "clipboard" ? (
              <>
                Copied as JSON (offline). Paste it into Claude Code with <code>/don-star commit design edits</code>. These edits stay here until you clear them.
              </>
            ) : (
              <>Couldn't queue: {done.message.replace(/\.$/, "")}. Your edits are still here; Copy as JSON hands them over another way.</>
            )}
          </span>
          <button type="button" className="rvdev-tray-ghost" onClick={() => setDone(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {open && (
        <ol className="rvdev-tray-list">
          {edits.map((e) => (
            <EditLine key={e.id} edit={e} />
          ))}
          <li className="rvdev-tray-foot">
            <button type="button" className="rvdev-tray-ghost" onClick={() => copy("json", JSON.stringify(buildBatch(edits), null, 2))}>
              {copied === "json" ? "Copied" : "Copy as JSON"}
            </button>
            {waiting > 0 && <span className="rvdev-tray-queue">Also {queueWords}</span>}
          </li>
        </ol>
      )}
    </div>
  );
}

function EditLine({ edit }: { edit: DesignEdit }) {
  const reach = edit.scope === "component" ? `Every ${edit.component}` : edit.inner ? `Override inside this ${edit.component}` : "This element only";
  return (
    <li className={`rvdev-tray-item is-${edit.scope}`}>
      <span className="rvdev-tray-scope" title={reach} aria-hidden />
      <span className="rvdev-tray-what">
        <span className="rvdev-tray-el">
          {edit.element}
          {edit.scope === "component" ? " · global" : edit.inner ? " · this instance" : ""}
        </span>
        <span className="rvdev-tray-change">
          {edit.label}: <s>{edit.from || "—"}</s> → <b>{edit.to}</b>
        </span>
        <span className="rvdev-tray-classes">
          {edit.remove.map((c) => (
            <s key={`-${c}`}>{c}</s>
          ))}
          {edit.add.map((c) => (
            <b key={`+${c}`}>{c}</b>
          ))}
        </span>
      </span>
      <button type="button" className="rvdev-tray-ghost" onClick={() => undoEdit(edit.id)} title="Undo this edit" aria-label={`Undo ${edit.label}`}>
        ×
      </button>
    </li>
  );
}
