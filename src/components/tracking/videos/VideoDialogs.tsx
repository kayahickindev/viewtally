import { useEffect, useRef, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { addVideosToCollections, fetchAllVideos, type VideoQuery } from "@/lib/tracking/api/client";
import type { VideoRow } from "@/lib/tracking/api/types";
import { formatFull, toDay } from "@/lib/tracking/format";
import { download } from "@/lib/csv";
import { VIDEO_DOWNLOAD, videosCsv } from "@/lib/tracking/videos-page";
import { MultiSelectFilter, type MultiSelectOption } from "../MultiSelectFilter";

/**
 * "Export Video Data": fetches every row the current filters reach
 * ("Fetching videos... n videos loaded"), then offers the download of the
 * tracker's own data.
 */
export function ExportVideosDialog({
  open,
  onOpenChange,
  workspaceId,
  query,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  query: VideoQuery;
}) {
  const [rows, setRows] = useState<VideoRow[] | null>(null);
  const [progress, setProgress] = useState<{ loaded: number; total: number }>({
    loaded: 0,
    total: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const queryKey = JSON.stringify(query);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    abort.current = ctl;
    setRows(null);
    setError(null);
    setProgress({ loaded: 0, total: 0 });
    fetchAllVideos(
      workspaceId,
      query,
      (loaded, total) => setProgress({ loaded, total }),
      ctl.signal,
    )
      .then((r) => !ctl.signal.aborted && setRows(r))
      .catch((e) => !ctl.signal.aborted && setError(e instanceof Error ? e.message : String(e)));
    return () => ctl.abort();
    // The query is captured when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workspaceId, queryKey]);

  const name = `videos-${toDay(new Date())}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="export-dialog">
        <DialogHeader>
          <DialogTitle>Export Video Data</DialogTitle>
          <DialogDescription>Download your video data in your preferred format.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          {error ? (
            <p className="text-destructive">Couldn't load videos: {error}</p>
          ) : rows ? (
            <p data-testid="export-ready">{formatFull(rows.length)} videos ready</p>
          ) : (
            <>
              <p>Fetching videos...</p>
              <p className="text-muted-foreground" data-testid="export-progress">
                {formatFull(progress.loaded)} videos loaded
              </p>
              <Progress value={progress.total ? (progress.loaded / progress.total) * 100 : 0} />
            </>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            variant="outline"
            onClick={() => {
              abort.current?.abort();
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          {rows ? (
            <>
              <Button
                variant="outline"
                onClick={() =>
                  download(`${name}.json`, JSON.stringify(rows, null, 2), {
                    ...VIDEO_DOWNLOAD,
                    type: "application/json",
                  })
                }
              >
                <Download className="h-4 w-4" />
                JSON
              </Button>
              <Button onClick={() => download(`${name}.csv`, videosCsv(rows), VIDEO_DOWNLOAD)}>
                <Download className="h-4 w-4" />
                Download CSV
              </Button>
            </>
          ) : (
            <Button disabled>
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading...
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Row menu and bulk bar "Add to Collections": pick collections, or name a new one. */
export function AddToCollectionsDialog({
  open,
  onOpenChange,
  workspaceId,
  videoIds,
  collections,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  videoIds: string[];
  collections: readonly MultiSelectOption[];
  onDone: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setPicked([]);
      setNewName("");
    }
  }, [open]);

  async function apply() {
    setBusy(true);
    try {
      await addVideosToCollections(workspaceId, {
        videoIds,
        collectionIds: picked,
        newCollection: newName.trim() || undefined,
      });
      toast.success(
        `Added ${videoIds.length} video${videoIds.length === 1 ? "" : "s"} to ${
          picked.length + (newName.trim() ? 1 : 0)
        } collection${picked.length + (newName.trim() ? 1 : 0) === 1 ? "" : "s"}`,
      );
      onDone();
      onOpenChange(false);
    } catch (e) {
      toast.error("Couldn't add to collections", {
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="add-to-collections-dialog">
        <DialogHeader>
          <DialogTitle>Add to Collections</DialogTitle>
          <DialogDescription>
            {videoIds.length} video{videoIds.length === 1 ? "" : "s"} selected.
          </DialogDescription>
        </DialogHeader>
        <MultiSelectFilter
          placeholder="Add to collections"
          options={collections}
          value={picked}
          onChange={setPicked}
          confirm={false}
          clearable={false}
          searchPlaceholder="Search collections..."
        />
        <Input
          aria-label="New collection name"
          placeholder="Or create a new collection"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy || (!picked.length && !newName.trim())} onClick={apply}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Apply Changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
