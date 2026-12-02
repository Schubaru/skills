// The review and developer tooling that rides on every page, installed in one call from
// main.tsx. Each install is only its small activation; the tool itself loads on first use.
//
// Its own module, not lines in main.tsx: main.tsx is hashed WHOLE into every screen's
// preview-shot version (vite-plugin-screen-versions.ts), so adding a tool there would re-shoot
// every board preview. Nothing a screen renders imports this file. Add the next tool HERE.
import { installReviewCapture } from "./review-capture";
import { installDevMode } from "./dev";

/** Pages that are the board's own, where the viewer control would sit on top of the board. */
const BOARD_PATHS = /^\/(review|projects|flows|oauth)(\/|$)/;

function installViewerControl(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.self !== window.top) return; // a board frame: the board owns what it shows
  } catch {
    return;
  }
  const mount = async () => {
    const [{ createRoot }, { createElement, Suspense, lazy }, live, loc] = await Promise.all([
      import("react-dom/client"),
      import("react"),
      import("./review/live-mode"),
      import("./review/window-location"),
    ]);
    const Control = lazy(() => import("./review/viewer-control"));
    const Layer = lazy(() => import("./review/live-layer"));
    const host = document.createElement("div");
    host.setAttribute("data-review-chrome", "");
    document.body.appendChild(host);
    function Tools() {
      const mode = live.useLiveCommentMode();
      const { pathname } = loc.useWindowLocation();
      if (BOARD_PATHS.test(pathname)) return null;
      return createElement(
        Suspense,
        { fallback: null },
        createElement(Control),
        mode.on ? createElement(Layer) : null,
      );
    }
    createRoot(host).render(createElement(Tools));
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void mount(), { once: true });
  else void mount();
}

export function installReviewTools(): void {
  // Framed by the review board: answer its snapshot-capture requests. No-op outside an iframe.
  installReviewCapture();
  // Dev mode (?dev=1 / ⌘⇧D / the board's </>): the inspector and the Design tool.
  installDevMode();
  // The viewer control and live-page comments on the app's own pages.
  installViewerControl();
}
