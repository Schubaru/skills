// /oauth/consent: where a person lets their coding agent read the screens they can open.
//
// Supabase's OAuth 2.1 server sends the person here with `?authorization_id=` (the dashboard's
// Authorization Path). The gate and AuthGate have already signed them in, so this screen only
// names the agent, says what it will and won't see, and approves or denies. Supabase issues the
// token; the token is THIS person's, so the agent sees exactly the boards they do
// (supabase/mcp-screens.sql) and nothing else in the project.
//
// Unbranded, in the gate's own style, like every screen of the preview's sign-in.
//
// ⚠ The client's NAME is self-declared (dynamic registration lets any client call itself
// anything), so the screen also shows where the approval returns to: the redirect's host is
// the one fact a look-alike can't fake.

import { useEffect, useState } from "react";
import { AuthGate } from "../auth/AuthProvider";
import { getSupabase } from "../auth/client";
import { gateStyles } from "../auth/LoginGate";

type Details = { clientName: string; returnsTo: string; email: string };

function returnHost(uri: string): string {
  try {
    const u = new URL(uri);
    return u.protocol === "http:" || u.protocol === "https:" ? u.host : `${u.protocol}//${u.host}`;
  } catch {
    return uri;
  }
}

function Consent() {
  const id = new URLSearchParams(window.location.search).get("authorization_id") ?? "";
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const sb = getSupabase();
    if (!sb || !id) {
      setError("This link is missing its request. Start again from your coding tool.");
      return;
    }
    let on = true;
    void sb.auth.oauth.getAuthorizationDetails(id).then(({ data, error: err }) => {
      if (!on) return;
      if (err || !data) {
        setError("This request has expired or was already used. Start again from your coding tool.");
        return;
      }
      // Already approved for this tool: Supabase answers with where to send them.
      if (!("authorization_id" in data)) {
        window.location.assign(data.redirect_url);
        return;
      }
      setDetails({ clientName: data.client.name || "A coding tool", returnsTo: returnHost(data.redirect_uri), email: data.user.email });
    });
    return () => {
      on = false;
    };
  }, [id]);

  const decide = async (approve: boolean) => {
    const sb = getSupabase();
    if (!sb) return;
    setBusy(true);
    const { data, error: err } = approve
      ? await sb.auth.oauth.approveAuthorization(id)
      : await sb.auth.oauth.denyAuthorization(id);
    if (err || !data?.redirect_url) {
      setBusy(false);
      setError("That didn't go through. Start again from your coding tool.");
      return;
    }
    window.location.assign(data.redirect_url);
  };

  return (
    <main style={gateStyles.page}>
      <div style={{ ...gateStyles.form, width: "min(360px, 88vw)" }}>
        {error ? (
          <>
            <h1 style={gateStyles.h1}>Can't connect</h1>
            <p style={gateStyles.hint}>{error}</p>
          </>
        ) : !details ? (
          <p style={gateStyles.hint}>One moment…</p>
        ) : (
          <>
            <h1 style={gateStyles.h1}>Let {details.clientName} read your screens?</h1>
            <p style={{ ...gateStyles.hint, textAlign: "left" }}>
              It will see the screens on the boards you can open, as code and pictures. Prices are hidden.
            </p>
            <p style={{ ...gateStyles.hint, textAlign: "left" }}>
              It can't change anything, and it can't read comments or anything else on the board.
            </p>
            <p style={{ ...gateStyles.hint, textAlign: "left" }}>
              Signed in as {details.email}. You'll go back to {details.returnsTo}.
            </p>
            <button type="button" style={{ ...gateStyles.button, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={() => void decide(true)}>
              Allow
            </button>
            <button type="button" style={gateStyles.linkish} disabled={busy} onClick={() => void decide(false)}>
              Don't allow
            </button>
          </>
        )}
      </div>
    </main>
  );
}

export default function OAuthConsent() {
  return (
    <AuthGate>
      <Consent />
    </AuthGate>
  );
}
