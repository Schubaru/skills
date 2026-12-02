// The look an admin set for the signed-in viewer (Manage access → Users), read once
// per page load and handed to flags.ts, which writes it into the viewer's setting when it changed.
// The sign-in gate already read it before its reload (middleware.ts), so this only catches up a
// viewer who was signed in before an admin changed their look. The default for everyone
// (default_look()) is read the same way, after it. A missing my_look() (the
// migration not applied yet) or no session leaves everything as it is.

import { useEffect } from "react";
import { adoptDefaultLook, adoptLook, isFramed, parseLook } from "../review-flags";

export function useAssignedLook(): void {
  useEffect(() => {
    if (isFramed()) return;
    let on = true;
    void (async () => {
      const { getSupabase } = await import("./client");
      const sb = getSupabase();
      if (!sb) return;
      const { data } = await sb.auth.getSession();
      if (!on || !data.session) return;
      const [mine, all] = await Promise.all([sb.rpc("my_look"), sb.rpc("default_look")]);
      if (!on) return;
      if (!mine.error) adoptLook(parseLook(mine.data));
      // After the person's own: a look set for them outranks the default.
      if (!all.error) adoptDefaultLook(parseLook(all.data));
    })();
    return () => {
      on = false;
    };
  }, []);
}
