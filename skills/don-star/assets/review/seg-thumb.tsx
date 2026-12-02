// The sliding thumb under a segmented control (the reviewer, 2026-10-08): one white
// pill that springs between options instead of each button lighting up on its
// own. Drop it in as the first child of any `.rv-seg`; it follows whichever
// `.rv-seg-btn.is-on` sibling is current, so callers keep their markup as is.

import { useLayoutEffect, useRef } from "react";

export function SegThumb() {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const thumb = ref.current;
    const seg = thumb?.parentElement;
    if (!thumb || !seg) return;
    let placed = false;
    // Only a change of option slides; a resize (the sidebar being dragged)
    // re-lands the thumb in place so it never trails the layout.
    const place = (animate = true) => {
      const on = seg.querySelector<HTMLElement>(":scope > .rv-seg-btn.is-on");
      if (!on) {
        thumb.style.opacity = "0";
        return;
      }
      const still = !placed || !animate;
      if (still) thumb.style.transition = "none";
      thumb.style.opacity = "1";
      thumb.style.width = `${on.offsetWidth}px`;
      thumb.style.transform = `translateX(${on.offsetLeft}px)`;
      if (still) {
        void thumb.offsetWidth;
        thumb.style.transition = "";
        placed = true;
      }
    };
    place();
    const mo = new MutationObserver(() => place());
    mo.observe(seg, { subtree: true, attributes: true, attributeFilter: ["class"], childList: true });
    const ro = new ResizeObserver(() => place(false));
    ro.observe(seg);
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, []);

  return <span ref={ref} className="rv-seg-thumb" aria-hidden />;
}
