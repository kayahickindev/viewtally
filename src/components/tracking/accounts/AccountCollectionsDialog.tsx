import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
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
import type { AccountRow } from "@/lib/tracking/api/types";
import { applyMembership, checkCollectionName, createCollection } from "@/lib/tracking/collections";
import type { CollectionRow } from "@/lib/tracking/shell-data";
import { MultiSelectFilter } from "../MultiSelectFilter";

/**
 * The account row menu's and bulk bar's "Add to Collections": the accounts
 * join the picked collections (or a new one) with every video they post.
 */
export function AccountCollectionsDialog({
  workspaceId,
  rows,
  collections,
  onClose,
  onDone,
}: {
  workspaceId: string;
  rows: AccountRow[] | null;
  collections: CollectionRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (rows) {
      setPicked([]);
      setNewName("");
    }
  }, [rows]);
  const check = newName.trim() ? checkCollectionName(newName, collections) : null;

  async function apply() {
    if (!rows) return;
    setBusy(true);
    try {
      const into = [...picked];
      if (check) {
        if (!check.ok) throw new Error(check.error ?? "Name the new collection");
        into.push((await createCollection(workspaceId, check.name)).id);
      }
      for (const c of into)
        await applyMembership(workspaceId, c, {
          addAccounts: rows.map((r) => r.id),
          removeAccounts: [],
          addVideos: [],
          removeVideos: [],
        });
      toast.success(
        `Added ${rows.length === 1 ? `@${rows[0].username}` : `${rows.length} accounts`} to ${
          into.length
        } collection${into.length === 1 ? "" : "s"}`,
      );
      onDone();
      onClose();
    } catch (e) {
      toast.error("Couldn't add to collections", { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!rows} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md" data-testid="account-collections-dialog">
        <DialogHeader>
          <DialogTitle>Add to Collections</DialogTitle>
          <DialogDescription>
            {rows?.length === 1 ? `@${rows[0].username}` : `${rows?.length ?? 0} accounts`} and
            every video they post.
          </DialogDescription>
        </DialogHeader>
        <MultiSelectFilter
          placeholder="Add to collections"
          options={collections.map((c) => ({ value: c.id, label: c.name }))}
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
        {check && !check.ok && check.error && (
          <p className="text-xs text-destructive">{check.error}</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={busy || (!picked.length && !check?.ok)}
            onClick={apply}
            data-testid="account-collections-apply"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Apply Changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
