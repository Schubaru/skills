/*
  The app's component catalog, as dev mode and the Design tool see it (src/review-options.ts
  DOCS). Tag a component with its catalog page so dev mode can link a tapped element to it:

    docsPage(PrimaryButton, "button")

  Read off the component itself, not its name: names repeat across an app, and a frame's
  components live in another window, so identity checks against an import can't work. A plain
  string key survives that crossing.
*/
import { DOCS } from "./review-options";

export const DOCS_PAGE = "__docsPage";

export function docsPage(component: object, slug: string): void {
  Object.defineProperty(component, DOCS_PAGE, { value: slug });
}

/** Where the catalog lives. */
export const DOCS_BASE = DOCS?.base ?? "/design-system";

/** Every catalog page: its slug and the component's name. Empty when the app has no catalog. */
export const COMPONENTS: { slug: string; name: string }[] = DOCS?.components ?? [];
