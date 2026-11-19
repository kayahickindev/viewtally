// Small pieces the Overview modules share: the module card with its edit-mode
// handle and ×, lazy mounting, the Gains | Total switch and the pills.

import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { GripVertical, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Modules mount as they scroll into view; until then each is an empty
 * bordered box.
 */
export function LazyMount({ minHeight, children }: { minHeight: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true);
      },
      { rootMargin: "200px" },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return (
    <div
      ref={ref}
      className="h-full"
      data-mounted={seen || undefined}
      style={seen ? undefined : { minHeight }}
    >
      {seen ? (
        children
      ) : (
        <div className="h-full rounded-xl border border-border" style={{ minHeight }} />
      )}
    </div>
  );
}

/** A module card. In edit mode it gets the drag handle (top left) and × (top right). */
export function ModuleCard({
  id,
  title,
  actions,
  leading,
  editing,
  onHide,
  drag,
  className,
  children,
}: {
  id: string;
  title: string;
  actions?: ReactNode;
  leading?: ReactNode;
  editing?: boolean;
  onHide?: () => void;
  drag?: {
    onDragStart: (e: DragEvent) => void;
    onDragOver: (e: DragEvent) => void;
    onDrop: (e: DragEvent) => void;
  };
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      data-module={id}
      aria-label={title}
      onDragOver={editing ? drag?.onDragOver : undefined}
      onDrop={editing ? drag?.onDrop : undefined}
      className={cn(
        "relative rounded-xl border border-border bg-card text-card-foreground",
        editing && "ring-1 ring-border",
        className,
      )}
    >
      {editing && (
        <>
          <button
            type="button"
            draggable
            onDragStart={drag?.onDragStart}
            aria-label={`Move ${title}`}
            className="absolute -left-3 -top-3 z-10 flex h-8 w-8 cursor-grab items-center justify-center rounded-full border border-border bg-background shadow-sm"
          >
            <GripVertical className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onHide}
            aria-label={`Hide ${title}`}
            className="absolute -right-3 -top-3 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-foreground text-background shadow-sm"
          >
            <X className="h-4 w-4" />
          </button>
        </>
      )}
      <header className="grid min-h-[58px] grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-border px-3 py-2 max-sm:grid-cols-1 max-sm:justify-items-start">
        <div className="flex min-w-0 items-center gap-2">{leading}</div>
        <h2 className="text-center text-sm font-semibold text-slate-800 max-sm:order-first max-sm:text-left dark:text-slate-100">
          {title}
        </h2>
        <div className="flex items-center justify-end gap-2">{actions}</div>
      </header>
      {children}
    </section>
  );
}

/** A small segmented switch (Gains | Total, Daily | Cumulative). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "sm",
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  size?: "sm" | "md";
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        "inline-flex rounded-md p-0.5",
        size === "sm"
          ? "border border-slate-200/50 bg-slate-100 dark:border-slate-800 dark:bg-slate-800"
          : "bg-muted",
      )}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            // 6 px corners and a faint rule after the first option.
            "rounded-md transition-colors",
            size === "sm" &&
              "[&:not(:last-child)]:border-r [&:not(:last-child)]:border-slate-200/50 dark:[&:not(:last-child)]:border-slate-700",
            size === "sm"
              ? "h-[18px] px-2 text-[10px] font-medium text-slate-600 dark:text-slate-400"
              : "h-7 px-2.5 text-sm text-muted-foreground",
            value === o.value &&
              (size === "sm"
                ? "bg-white text-slate-900 shadow-sm dark:bg-slate-600 dark:text-slate-50"
                : "bg-background text-foreground shadow-sm"),
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Pill({
  tone,
  children,
  title,
}: {
  tone: "purple" | "blue" | "grey";
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold",
        // A purple-500 pill with a glow (#a855f7, #9333ea).
        tone === "purple" &&
          "border-purple-500 text-purple-600 shadow-[0_0_0_3px] shadow-purple-500/15 dark:border-purple-400 dark:text-purple-300",
        tone === "blue" && "border-blue-500 text-blue-600 dark:border-blue-400 dark:text-blue-300",
        tone === "grey" && "border-border font-normal text-slate-500 dark:text-slate-400",
      )}
    >
      {children}
    </span>
  );
}
