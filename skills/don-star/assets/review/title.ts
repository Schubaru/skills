// The browser tab's title on the project surfaces: the studio's name (brand.ts), with an open
// project's name in front, so two boards tell themselves apart in the tab strip. The app's own
// routes keep whatever titles the app sets.

import { useEffect } from "react";
import { BRAND } from "./brand";

export const SITE_TITLE = `${BRAND.name} review`;

/** "Checkout · Acme review". A project named like the brand doesn't say it twice. */
export const projectTitle = (name: string) => (name === BRAND.name ? SITE_TITLE : `${name} · ${SITE_TITLE}`);

/** Titles the tab after the open project, and gives the old title back on the way out. */
export function useProjectTitle(name: string) {
  useEffect(() => {
    const prev = document.title;
    document.title = projectTitle(name);
    return () => {
      document.title = prev;
    };
  }, [name]);
}
