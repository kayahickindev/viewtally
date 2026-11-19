// A collection: the breadcrumb, the Overview | Videos (n) |
// Accounts (n) tabs, and Settings (rename, delete). Each tab is
// the matching page scoped to the collection. The name is the URL key, case
// as typed.

import { createFileRoute, Link } from "@tanstack/react-router";
import { FolderX } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { TrackingPage } from "@/components/tracking/TrackingPage";
import { AllAccounts } from "@/components/tracking/accounts/AllAccounts";
import { useCollectionDialogs } from "@/components/tracking/collections/CollectionDialogs";
import { OverviewPage } from "@/components/tracking/overview/OverviewPage";
import { AllVideos } from "@/components/tracking/videos/AllVideos";
import { Button } from "@/components/ui/button";
import { fetchVideos } from "@/lib/tracking/api/client";
import { fetchAccountRows } from "@/lib/tracking/api/accounts-client";
import { useCollections, type CollectionRow } from "@/lib/tracking/shell-data";
import {
  TRACKING_BASE,
  validateCollectionSearch,
  type CollectionSearch,
  type CollectionTab,
} from "@/lib/tracking/url-state";
import { useCanonicalSearch } from "@/lib/tracking/accounts-view";
import { useWorkspace } from "@/lib/workspace";
import { useWorkspaceRole } from "@/lib/workspace-role";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/tracking/collections/$name")({
  validateSearch: validateCollectionSearch,
  component: CollectionPage,
});

/** Matches the name as typed first; a different case still finds it. */
export function findCollection(rows: readonly CollectionRow[] | undefined, name: string) {
  return (
    rows?.find((c) => c.name === name) ??
    rows?.find((c) => c.name.toLowerCase() === name.toLowerCase())
  );
}

function useCounts(ws: string | undefined, id: string | undefined) {
  const videos = useQuery({
    queryKey: ["tracking-api", "videos", ws, "collection-count", id],
    enabled: !!ws && !!id,
    queryFn: () => fetchVideos(ws!, { collectionIds: [id!] }, 0, 1),
  });
  const accounts = useQuery({
    queryKey: ["tracking-api", "accounts", ws, undefined, undefined, [], [id]],
    enabled: !!ws && !!id,
    queryFn: () => fetchAccountRows(ws!, { platforms: [], collectionIds: [id!] }),
  });
  return { videos: videos.data?.total, accounts: accounts.data?.length };
}

function CollectionPage() {
  const { name } = Route.useParams();
  const navigate = Route.useNavigate();
  const search = useCanonicalSearch(Route.useSearch(), validateCollectionSearch, (s) =>
    navigate({ search: s, replace: true }),
  );
  const { active } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const ws = active?.id;
  const { data, isLoading } = useCollections(ws);
  const found = findCollection(data, name);
  const counts = useCounts(ws, found?.id);
  const dialogs = useCollectionDialogs(ws, data ?? []);
  const tab = search.tab ?? "overview";
  const crumbs = ["Collections", found?.name ?? name];
  const to = `${TRACKING_BASE}/collections/$name` as const;

  // "…" while the collection or its count loads; 0 only for a missing collection.
  const count = (n: number | undefined) => (isLoading || !ws ? "…" : found ? (n ?? "…") : 0);
  const tabs: { value: CollectionTab | "overview"; label: string }[] = [
    { value: "overview", label: "Overview" },
    { value: "collections_videos", label: `Videos (${count(counts.videos)})` },
    { value: "collections_accounts", label: `Accounts (${count(counts.accounts)})` },
  ];
  const setSearch = (patch: Partial<CollectionSearch>, replace?: boolean) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace });
  const open = (kind: Parameters<typeof dialogs.open>[0]) => found && dialogs.open(kind, found);

  const actions = (
    <div className="flex w-full flex-wrap items-center gap-x-6 gap-y-1">
      <nav
        className="flex items-center gap-1"
        aria-label="Collection tabs"
        data-testid="collection-tabs"
      >
        {tabs.map((t) => (
          <Link
            key={t.value}
            to={to}
            params={{ name }}
            search={t.value === "overview" ? {} : { tab: t.value }}
            aria-current={tab === t.value ? "page" : undefined}
            className={cn(
              "border-b-2 px-3 py-1.5 text-sm transition-colors",
              tab === t.value
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {/* There are no Notifications or Smart Filters tabs. Settings only renames and
          deletes, so a viewer has none. */}
      {canWrite && (
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={!found}
            onClick={() => open("settings")}
            className="text-muted-foreground hover:text-foreground"
          >
            Settings
          </Button>
        </div>
      )}
    </div>
  );

  return (
    // A missing collection has no tabs or Settings to offer.
    <TrackingPage crumbs={crumbs} actions={!isLoading && ws && !found ? undefined : actions}>
      {isLoading || !ws ? null : !found ? (
        // An icon tile, a bold title and two lines, on the page itself.
        <div role="status" className="flex flex-col items-center px-6 pb-16 pt-[110px] text-center">
          <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-800">
            <FolderX className="h-5 w-5 text-slate-500 dark:text-slate-400" aria-hidden />
          </div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-50">
            Collection Not Found
          </h2>
          <p className="mt-3 text-base text-slate-600 dark:text-slate-400">
            The requested collection could not be found.
          </p>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
            Please check the URL and try again.
          </p>
        </div>
      ) : tab === "collections_videos" ? (
        <AllVideos
          key={found.id}
          workspaceId={ws}
          search={search}
          navigate={(patch, opts) => setSearch(patch, opts?.replace)}
          collection={found}
          onTrackAndAdd={() => open("addContent")}
        />
      ) : tab === "collections_accounts" ? (
        <AllAccounts
          key={found.id}
          workspaceId={ws}
          search={search}
          navigate={(patch) => setSearch(patch)}
          collection={found}
          onTrackAndAdd={() => open("addContent")}
        />
      ) : (
        // TrackingPage's 8px gutter is the only outer spacing.
        <OverviewPage key={found.id} collection={found} onTrackAndAdd={() => open("addContent")} />
      )}
      {dialogs.element}
    </TrackingPage>
  );
}
