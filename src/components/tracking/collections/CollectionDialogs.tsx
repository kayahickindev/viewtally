// The collection dialogs the app uses (
// audit): Rename, Settings (Edit Name and Delete) and Delete. The sidebar "…"
// menu and the collection page open the same ones through useCollectionDialogs.
// Add content lives in AddContentDialog.tsx.

import { useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Settings as SettingsIcon } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import {
  checkCollectionName,
  deleteCollection,
  NAME_RULE,
  refreshCollectionReads,
  renameCollection,
} from "@/lib/tracking/collections";
import type { CollectionRow } from "@/lib/tracking/shell-data";
import { TRACKING_BASE } from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";
import { AddContentDialog } from "./AddContentDialog";

type CollectionDialogKind = "rename" | "settings" | "delete" | "addContent";

type Open = { kind: CollectionDialogKind; collection: CollectionRow } | null;

/** One host for every dialog; `open(kind, collection)` shows one. */
export function useCollectionDialogs(workspaceId: string | undefined, all: CollectionRow[]) {
  const [state, setState] = useState<Open>(null);
  const qc = useQueryClient();
  const close = () => setState(null);
  const changed = () => void refreshCollectionReads(qc, workspaceId);
  // A dialog follows its collection's latest row (a rename, new access).
  const current = state && (all.find((c) => c.id === state.collection.id) ?? state.collection);
  const open = (kind: CollectionDialogKind, collection: CollectionRow) =>
    setState({ kind, collection });
  const props = { collection: current!, all, onClose: close, onChanged: changed, open };
  const element =
    !state || !workspaceId ? null : state.kind === "rename" ? (
      <RenameDialog {...props} />
    ) : state.kind === "settings" ? (
      <SettingsDialog {...props} />
    ) : state.kind === "delete" ? (
      <DeleteDialog {...props} />
    ) : (
      <AddContentDialog
        workspaceId={workspaceId}
        collection={current!}
        onClose={close}
        onChanged={changed}
      />
    );
  return { open, element };
}

interface DialogProps {
  collection: CollectionRow;
  all: CollectionRow[];
  onClose: () => void;
  onChanged: () => void;
  open: (kind: CollectionDialogKind, c: CollectionRow) => void;
}

function Frame({
  title,
  description,
  icon,
  children,
  footer,
  onClose,
  className,
  testId,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  className?: string;
  testId: string;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn("max-w-md", className)} data-testid={testId}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            {icon}
            {title}
          </DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}

const run = async (what: () => Promise<unknown>, done: string, after: () => void) => {
  try {
    await what();
    toast.success(done);
    after();
    return true;
  } catch (e) {
    toast.error((e as Error).message);
    return false;
  }
};

// ---- Rename --------------------------------------------------------------------

function RenameDialog({ collection, all, onClose, onChanged }: DialogProps) {
  const navigate = useNavigate();
  const [name, setName] = useState(collection.name);
  const [busy, setBusy] = useState(false);
  const check = checkCollectionName(name, all, collection.id);
  const unchanged = name.trim() === collection.name;

  const submit = async () => {
    if (!check.ok || unchanged) return;
    setBusy(true);
    const ok = await run(
      () => renameCollection(collection.id, check.name),
      `Renamed to ${check.name}`,
      onChanged,
    );
    setBusy(false);
    if (!ok) return;
    onClose();
    navigate({ to: `${TRACKING_BASE}/collections/$name`, params: { name: check.name } });
  };

  return (
    <Frame
      testId="rename-dialog"
      title="Edit Collection Name"
      description="Name your collection"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={submit}
            disabled={busy || !check.ok || unchanged}
            data-testid="rename-submit"
          >
            Update
          </Button>
        </>
      }
    >
      <Input
        aria-label="Collection name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void submit()}
        autoFocus
      />
      {!check.ok && check.error && !unchanged && (
        <p className="text-sm text-destructive" role="alert">
          {check.error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{NAME_RULE}</p>
    </Frame>
  );
}

// ---- Settings ------------------------------------------------------------------

function Card({ title, body, action }: { title: string; body: string; action: ReactNode }) {
  return (
    <div className="flex flex-col justify-between gap-6 rounded-xl border border-border p-5">
      <div className="space-y-2">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{body}</p>
      </div>
      <div className="flex justify-end">{action}</div>
    </div>
  );
}

function SettingsDialog({ collection, onClose, open }: DialogProps) {
  return (
    <Frame
      testId="settings-dialog"
      icon={<SettingsIcon className="h-5 w-5 text-muted-foreground" />}
      title="Collection Settings"
      description="Rename or delete this collection."
      onClose={onClose}
      className="max-w-2xl"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Card
          title="Edit Name"
          body="Rename the collection. Its accounts and videos stay as they are."
          action={
            <Button variant="secondary" onClick={() => open("rename", collection)}>
              Edit Name
            </Button>
          }
        />
        <Card
          title="Delete Collection"
          body="Remove the collection. Its videos and accounts stay tracked."
          action={
            <Button variant="destructive" onClick={() => open("delete", collection)}>
              Delete Collection
            </Button>
          }
        />
      </div>
    </Frame>
  );
}

// ---- Delete --------------------------------------------------------------------

function DeleteDialog({ collection, onClose, onChanged }: DialogProps) {
  const navigate = useNavigate();
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent data-testid="delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{collection.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The collection leaves the sidebar. Its videos and accounts stay tracked, and their
            history is kept.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            data-testid="delete-confirm"
            onClick={async () => {
              const ok = await run(
                () => deleteCollection(collection.id),
                `Deleted ${collection.name}`,
                onChanged,
              );
              if (ok) {
                onClose();
                navigate({ to: `${TRACKING_BASE}/collections` });
              }
            }}
          >
            Delete Collection
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
