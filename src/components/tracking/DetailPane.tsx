import { useEffect, useRef, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { useSidebarOptional } from "@/components/ui/sidebar";

/**
 * The split detail pane: the list stays on the
 * left, scrollable and clickable; the pane opens on the right behind a drag
 * handle. The sidebar drops to its rail while the pane is open and comes back
 * on close. "→" closes it; Escape deliberately does not close it.
 */
export function DetailPane({
  open,
  onClose,
  pane,
  header,
  children,
}: {
  open: boolean;
  onClose: () => void;
  pane: ReactNode;
  header?: ReactNode;
  children: ReactNode;
}) {
  const sidebar = useSidebarOptional();
  const setAutoCollapsed = sidebar?.setAutoCollapsed;
  useEffect(() => {
    if (!setAutoCollapsed) return;
    setAutoCollapsed(open);
    return () => setAutoCollapsed(false);
  }, [open, setAutoCollapsed]);

  // Keyboard: opening moves focus into the pane; closing hands it
  // back to whatever opened it, usually the row.
  const asideRef = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    asideRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return <div className="h-full min-h-0">{children}</div>;

  return (
    <ResizablePanelGroup orientation="horizontal" className="h-full min-h-0">
      <ResizablePanel id="detail-list-panel" minSize="25%">
        <div className="h-full min-h-0 overflow-hidden">{children}</div>
      </ResizablePanel>
      <ResizableHandle withHandle />
      {/* The pane opens at about a third of the frame: 477 px at 1440 and about 290 px
          at 960, so the list keeps its columns. */}
      <ResizablePanel id="detail-pane-panel" defaultSize="34%" minSize="25%">
        <aside
          ref={asideRef}
          tabIndex={-1}
          // Narrower than its content, the pane clips at the right edge and
          // scrolls sideways instead of wrapping every label.
          className="flex h-full min-h-0 flex-col overflow-x-auto overflow-y-hidden bg-background outline-none [&>*]:min-w-[440px]"
          aria-label="Detail pane"
          data-testid="detail-pane"
        >
          <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label="Close detail pane"
              onClick={onClose}
            >
              <ArrowRight className="h-4 w-4" />
            </Button>
            <div className="min-w-0 flex-1">{header}</div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{pane}</div>
        </aside>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
