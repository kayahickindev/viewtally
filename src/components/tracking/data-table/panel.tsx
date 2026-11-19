import { useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * Sort and Advanced open as panels on the right under the header,
 * over a page washed white and lightly blurred. The backdrop sits under the popover (z-50) and
 * above everything else; a click on it closes the panel through the popover's
 * own outside-click handling.
 */
export function PanelBackdrop({ open }: { open: boolean }) {
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div
      aria-hidden
      data-testid="panel-backdrop"
      className="fixed inset-0 z-40 bg-slate-500/15 backdrop-blur-[1px] animate-in fade-in-0"
    />,
    document.body,
  );
}

/**
 * Offsets that line a popover opened from `trigger` (side bottom, align end)
 * up 12 px past the right edge of `anchor` (the filter row, so the panel meets
 * the content edge) and 12 px below its bottom: level with the table's header
 * row. Measured each
 * time it opens, so a wrapped header still lines up.
 */
export function usePanelOffsets(
  open: boolean,
  trigger: RefObject<HTMLElement | null>,
  anchor?: RefObject<HTMLElement | null>,
) {
  const [offsets, setOffsets] = useState({ sideOffset: 4, alignOffset: 0 });
  useLayoutEffect(() => {
    if (!open || !anchor?.current || !trigger.current) return;
    const a = anchor.current.getBoundingClientRect();
    const t = trigger.current.getBoundingClientRect();
    setOffsets({ sideOffset: a.bottom - t.bottom + 12, alignOffset: t.right - a.right - 12 });
  }, [open, anchor, trigger]);
  return anchor ? offsets : { sideOffset: 4, alignOffset: 0 };
}
