import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Download, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/lib/workspace";
import { useWorkspaceRole } from "@/lib/workspace-role";
import { formatDate } from "@/lib/tracking/format";
import { useCreatorsOverview } from "@/lib/tracking/payouts/client";
import { downloadLedger } from "@/lib/tracking/payouts/csv";
import type { Creator } from "@/lib/tracking/payouts/types";
import { EmptyState } from "../EmptyState";
import { TrackingPage } from "../TrackingPage";
import { CreatorsTable } from "./CreatorsTable";
import { AddCreatorDialog, EditCreatorSheet } from "./dialogs";
import { money, MonthList, ProgramCard } from "./ProgramPanel";

/**
 * Creators: the one bonus
 * program read-only, its calendar posting months, and the selected month's
 * ledger per creator. It computes and shows; it pays nobody.
 */
export function CreatorsPage({
  week,
  group,
}: {
  week: string;
  /** A group picked in the sidebar; without one the page is All Creators. */
  group?: { id: string; name: string };
}) {
  const CRUMBS = ["Creators", group?.name ?? "All Creators"];
  const { active } = useWorkspace();
  // The creators API is owner-only, so only an admin is offered Add and Edit.
  const { isOwner } = useWorkspaceRole();
  const workspaceId = active?.id;
  const navigate = useNavigate();
  const q = useCreatorsOverview(workspaceId, week);
  const view = q.data;
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Creator | null>(null);

  if (q.isError && !view)
    return (
      <TrackingPage crumbs={CRUMBS}>
        <div className="rounded-xl border bg-card">
          <EmptyState variant="error" title="Couldn't load creators" onRetry={() => q.refetch()} />
        </div>
      </TrackingPage>
    );

  if (!view)
    return (
      <TrackingPage crumbs={CRUMBS}>
        <div className="flex flex-col gap-4" data-testid="creators-loading" aria-busy>
          <Skeleton className="h-28 rounded-2xl" />
          <div className="flex gap-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-20 w-52 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-96 rounded-xl" />
        </div>
      </TrackingPage>
    );

  // The page reads the one bonus program; another group has nothing to show yet.
  if (!view.program || (group && group.id !== view.program.id))
    return (
      <TrackingPage crumbs={CRUMBS}>
        <div className="rounded-xl border bg-card">
          <EmptyState
            title="No bonus program yet"
            description="The program's milestone tiers are set up once, on the server. Creators appear here when they are in it."
          />
        </div>
      </TrackingPage>
    );

  const m = view.selected;
  const open = (w: string) =>
    navigate({ to: ".", search: (prev: Record<string, unknown>) => ({ ...prev, week: w }) });
  const earning = view.rows.reduce((n, r) => n + r.earningPosts, 0);

  return (
    <TrackingPage crumbs={CRUMBS}>
      {/* While another month loads, the previous one stays on screen, dimmed and marked busy. */}
      <div
        className={cn(
          "flex flex-col gap-4 transition-opacity",
          q.isPlaceholderData && "opacity-60",
        )}
        aria-busy={q.isPlaceholderData || undefined}
        data-testid="creators-content"
      >
        <ProgramCard program={view.program} />
        <MonthList months={view.months} selected={m.month} onSelect={open} />
        <section
          className="flex flex-wrap items-end justify-between gap-3"
          aria-label="Selected month"
        >
          <div>
            <h1 className="text-2xl font-semibold">{m.name}</h1>
            <p className="text-sm text-muted-foreground">
              Videos posted {m.range} · {money(m.bonusCents)} in milestone bonuses · {earning}{" "}
              earning videos ·{" "}
              {m.openWindows > 0
                ? `${m.openWindows} windows open until ${formatDate(m.lastWindowEnd)}`
                : `pays ${formatDate(m.paysOn)}`}
              {m.unconfirmed > 0 && (
                <span className="font-medium text-amber-700 dark:text-amber-300">
                  {" "}
                  · {m.unconfirmed} unconfirmed
                </span>
              )}
            </p>
          </div>
          <div className="flex gap-2">
            {isOwner && (
              <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                <Plus className="mr-1.5 h-4 w-4" /> Add Creator
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={!earning}
              onClick={() => downloadLedger(m.name, view)}
              title="One row per earning video, in the ledger's columns"
            >
              <Download className="mr-1.5 h-4 w-4" /> Download ledger CSV
            </Button>
          </div>
        </section>
        {view.rows.length ? (
          <CreatorsTable
            rows={view.rows}
            monthLabel={m.name}
            onEdit={isOwner ? (r) => setEditing(r.creator) : undefined}
          />
        ) : (
          <div className="rounded-xl border bg-card">
            <EmptyState
              title="No creators in the program yet"
              description={
                isOwner
                  ? "Add a creator and link their tracked accounts to see what they earn."
                  : "An admin adds creators and links their tracked accounts."
              }
            >
              {isOwner && (
                <Button onClick={() => setAdding(true)}>
                  <Plus className="mr-1.5 h-4 w-4" /> Add Creator
                </Button>
              )}
            </EmptyState>
          </div>
        )}
      </div>
      <AddCreatorDialog
        open={adding}
        onOpenChange={setAdding}
        workspaceId={workspaceId}
        view={view}
      />
      <EditCreatorSheet
        creator={editing}
        onOpenChange={(o) => !o && setEditing(null)}
        workspaceId={workspaceId}
        view={view}
      />
    </TrackingPage>
  );
}
