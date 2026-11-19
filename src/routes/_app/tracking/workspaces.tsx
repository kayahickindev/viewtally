import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Plus, Users } from "lucide-react";
import { WorkspaceLogo } from "@/components/tracking/AppSidebar";
import { TrackingPage } from "@/components/tracking/TrackingPage";
import { CreateWorkspaceDialog } from "@/components/tracking/CreateWorkspaceDialog";
import { useWorkspace } from "@/lib/workspace";
import { ROLE_LABEL } from "@/lib/tracking/api/team-client";
import { useMemberCount } from "@/lib/tracking/shell-data";
import { cn } from "@/lib/utils";
import { LANDING_PATH } from "@/lib/tracking/url-state";
import { BRAND } from "@/lib/brand";

export const Route = createFileRoute("/_app/tracking/workspaces")({
  // ?create=1 opens the create dialog at once (the sidebar's New workspace and
  // a signed-in user with no workspace both arrive this way).
  validateSearch: (s: Record<string, unknown>): { create?: boolean } =>
    s.create === true || s.create === "true" || s.create === 1 || s.create === "1"
      ? { create: true }
      : {},
  component: Workspaces,
});

function Workspaces() {
  const { workspaces, active, setActive } = useWorkspace();
  const navigate = useNavigate();
  const { create } = Route.useSearch();
  const [creating, setCreating] = useState(!!create);
  // The sidebar can send ?create=true while this page is already open.
  useEffect(() => {
    if (create) setCreating(true);
  }, [create]);
  const members = useMemberCount(active?.id);
  const open = (id: string) => {
    setActive(id);
    navigate({ to: LANDING_PATH });
  };
  // /workspaces: a centered 896px column, cards in
  // a two-column grid with the current one ringed, and a dashed create row.
  return (
    <TrackingPage crumbs={["Workspaces"]}>
      <div className="mx-auto flex min-h-full max-w-[896px] flex-col justify-center gap-6 py-10">
        <div className="space-y-1">
          <p
            aria-hidden
            className="text-2xl font-semibold tracking-[-0.6px] text-slate-900 dark:text-slate-50"
          >
            Your workspaces
          </p>
          <p className="text-sm text-muted-foreground">
            Pick a workspace to open. You can switch any time from the sidebar.
          </p>
        </div>
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.275px] text-muted-foreground">
            Active <span className="ml-1 font-normal">{workspaces.length}</span>
          </p>
          <ul className="grid gap-4 sm:grid-cols-2">
            {workspaces.map((w) => {
              const current = w.id === active?.id;
              return (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => open(w.id)}
                    className={cn(
                      "w-full rounded-xl border bg-card text-left transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      current
                        ? "border-slate-900 ring-1 ring-slate-900 dark:border-slate-500 dark:ring-slate-500"
                        : "border-border",
                    )}
                  >
                    <span className="flex items-start gap-3 p-4">
                      <WorkspaceLogo workspace={w} size={44} />
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-semibold">{w.name}</span>
                          {current && (
                            <span className="ml-auto rounded-full bg-foreground px-2 text-[10px] font-medium leading-[15px] text-background">
                              Current
                            </span>
                          )}
                        </span>
                        <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                          <span className="rounded bg-emerald-100 px-1 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                            Active
                          </span>
                          {BRAND.name}
                        </span>
                      </span>
                    </span>
                    <span className="flex items-center gap-3 border-t border-border px-4 py-2.5 text-[11px] text-muted-foreground">
                      <span className="rounded-md bg-muted px-1.5 font-medium text-slate-600 dark:text-slate-300">
                        {ROLE_LABEL[w.role]}
                      </span>
                      {current && members.data != null && (
                        <span className="flex items-center gap-1">
                          <Users className="h-3 w-3" /> {members.data}{" "}
                          {members.data === 1 ? "member" : "members"}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="flex h-[50px] w-full items-center justify-center gap-2 rounded-xl border border-dashed border-field text-sm text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Plus className="h-4 w-4" /> Create workspace
        </button>
      </div>
      <CreateWorkspaceDialog open={creating} onOpenChange={setCreating} />
    </TrackingPage>
  );
}
