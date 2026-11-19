import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TrackingPage } from "@/components/tracking/TrackingPage";
import { checkCollectionName, createCollection, NAME_RULE } from "@/lib/tracking/collections";
import { useCollections } from "@/lib/tracking/shell-data";
import { TRACKING_BASE } from "@/lib/tracking/url-state";
import { useWorkspace } from "@/lib/workspace";
import { useWorkspaceRole } from "@/lib/workspace-role";

// `/collections` creates a collection (there is no index
// list, the list lives in the sidebar). The name is the only step: the app
// never used hashtags, and Add content opens from the new collection's page.
export const Route = createFileRoute("/_app/tracking/collections/")({
  component: CreateCollection,
});

function CreateCollection() {
  const { active } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const ws = active?.id;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const collections = useCollections(ws);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const check = checkCollectionName(name, collections.data ?? []);

  const create = async () => {
    if (!check.ok || !ws) return;
    setBusy(true);
    try {
      const row = await createCollection(ws, check.name);
      await qc.invalidateQueries({ queryKey: ["tracking", "collections", ws] });
      navigate({ to: `${TRACKING_BASE}/collections/$name`, params: { name: row.name } });
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };

  // A viewer reaches this page only by its URL; it has nothing to read, so it says why.
  if (active && !canWrite)
    return (
      <TrackingPage crumbs={["New Collection"]} crumbLine>
        <div
          role="status"
          className="flex flex-col items-center px-6 pb-16 pt-[110px] text-center"
          data-testid="collection-viewer-note"
        >
          <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-50">
            Viewers can look but not change anything
          </h2>
          <p className="mt-3 text-base text-slate-600 dark:text-slate-400">
            Ask an admin to create a collection.
          </p>
        </div>
      </TrackingPage>
    );

  return (
    <TrackingPage crumbs={["New Collection"]} crumbLine>
      <div className="mx-auto flex max-w-5xl flex-col items-center gap-8 py-10 sm:pb-20 sm:pt-[182px]">
        <div className="space-y-2 text-center">
          <h2 className="text-3xl font-bold text-slate-900 sm:text-4xl dark:text-slate-50">
            Create New Collection
          </h2>
          <p className="text-slate-600 sm:text-lg dark:text-slate-400">
            Organize your content into collections for better management
          </p>
        </div>
        <div
          className="w-full space-y-4 rounded-2xl border border-border bg-card p-6 shadow-lg sm:px-16 sm:py-8"
          data-testid="collection-wizard"
        >
          <div className="space-y-1">
            <h2 className="text-xl font-semibold">Collection Name</h2>
            <p className="text-sm text-muted-foreground">
              Enter a name for your collection. You add accounts and videos on the next page.
            </p>
          </div>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void create()}
            placeholder="e.g., Creator X or Street Interviews"
            aria-label="Collection name"
            className="h-11"
            autoFocus
          />
          <p className="text-xs text-muted-foreground">{NAME_RULE}</p>
          {!check.ok && check.error && (
            <p className="text-sm text-destructive" role="alert">
              {check.error}
            </p>
          )}
          <div className="flex justify-end pt-2">
            <Button
              onClick={create}
              disabled={!check.ok || busy}
              // Disabled stays purple at half strength.
              className="disabled:bg-primary disabled:text-primary-foreground disabled:opacity-50 dark:disabled:bg-purple-600"
              data-testid="create-collection"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Create Collection
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </TrackingPage>
  );
}
