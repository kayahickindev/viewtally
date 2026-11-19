import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/**
 * The frame every tracking page shares. Pages sit 8px inside the content edge
 * with no title bar; only nested pages (a collection) show a breadcrumb line,
 * with their tabs and actions on it. A single crumb is the page's accessible
 * name only, unless `crumbLine` shows it, as the New Collection page does.
 */
export function TrackingPage({
  crumbs,
  actions,
  crumbLine = false,
  children,
}: {
  crumbs: readonly string[];
  actions?: ReactNode;
  crumbLine?: boolean;
  children: ReactNode;
}) {
  const header = crumbs.length > 1 || !!actions;
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {header ? (
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 px-4 py-2 text-sm">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
            {crumbs.map((c, i) => (
              <span key={`${c}-${i}`} className="flex items-center gap-1.5">
                {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                <span
                  className={
                    i === crumbs.length - 1
                      ? "font-medium text-foreground"
                      : "text-muted-foreground"
                  }
                  aria-current={i === crumbs.length - 1 ? "page" : undefined}
                >
                  {c}
                </span>
              </span>
            ))}
          </nav>
          {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
        </header>
      ) : crumbLine ? (
        <h1 className="shrink-0 px-5 pt-5 text-xs font-medium text-slate-900 dark:text-slate-100">
          {crumbs.at(-1)}
        </h1>
      ) : (
        <h1 className="sr-only">{crumbs.at(-1)}</h1>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-2">{children}</div>
    </div>
  );
}
