// THE VIEWER CONTROL on the app's own pages (not the board): a small corner control with the
// three things a reviewer switches while walking the live app.
//   · Comments: pin a comment on this page. It is stored once and shows on every board frame
//     of the same page (live-pages.ts), and here, whenever comment mode is on.
//   · Features: the viewer's flag switches (review-flags.ts), the same setting the board's
//     Features pill writes, so a switch here holds on the board and in every tab.
//   · Device: Responsive · iPhone · Android, written onto the URL as `os=` (review-device.ts)
//     on routes in APP_PATHS, for an app that dresses itself per phone.
// The address bar names the state as it changes (link.ts addressFor), so a copied URL opens
// what this tab shows. Mounted by review-tools.ts in its own root; hidden inside board frames.
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { FLAGS, setOffFlags, useOffFlags, type FlagKey } from "../review-flags";
import { OSES, isAppPath, readOs, type DeviceId } from "../review-device";
import { useAssignedLook } from "../auth/assigned-look";
import { addressFor } from "./link";
import { FlagsPill } from "./flags-ui";
import { setLiveCommentMode, useLiveCommentMode } from "./live-mode";
import { useWindowLocation } from "./window-location";
import "./review.css";
import "./viewer-control.css";

/** Replace the address, then tell the app's router (it listens for popstate). */
function replaceAddress(next: string) {
  if (next === window.location.pathname + window.location.search + window.location.hash) return;
  history.replaceState(history.state, "", next);
  window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
}

export default function ViewerControl() {
  useAssignedLook();
  const { pathname, search } = useWindowLocation();
  const off = useOffFlags();
  const live = useLiveCommentMode();
  const device: DeviceId = readOs(search) ?? "web";
  const devices = isAppPath(pathname);

  // The address names the device and the flags, so a copied URL is what this tab shows.
  useEffect(() => {
    const next = addressFor(pathname + search + window.location.hash, { device: devices ? device : null, off });
    if (next) replaceAddress(next);
  }, [pathname, search, device, devices, off]);

  const pickDevice = (next: DeviceId) => {
    const at = addressFor(pathname + search + window.location.hash, { device: next, off });
    if (at) replaceAddress(at);
  };

  return createPortal(
    <div className="rv-root rv-viewer" data-review-chrome="">
      <button
        type="button"
        className={`rv-page-trigger rv-viewer-comments${live.on ? " is-on" : ""}`}
        aria-pressed={live.on}
        onClick={() => setLiveCommentMode(!live.on)}
      >
        {live.on ? "Done commenting" : "Comment"}
      </button>
      {FLAGS.length > 0 || devices ? (
        <FlagsPill
          flags={FLAGS.map((f) => f.key)}
          off={off}
          onChange={(next: Set<FlagKey>) => setOffFlags(next)}
          look={
            devices
              ? {
                  options: [
                    { id: "web" as DeviceId, label: "Responsive", title: "The website, at this window's width" },
                    ...OSES.map((o) => ({ id: o.id as DeviceId, label: o.label, title: `${o.device} (${o.w}×${o.h})` })),
                  ],
                  value: device,
                  onPick: pickDevice,
                }
              : undefined
          }
        />
      ) : null}
    </div>,
    document.body,
  );
}
