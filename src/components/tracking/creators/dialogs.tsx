import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { Platform } from "@/lib/tracking/format";
import { useSaveCreator } from "@/lib/tracking/payouts/client";
import type { Creator, CreatorsOverview, LinkedAccount } from "@/lib/tracking/payouts/types";
import { PlatformIcon } from "../PlatformIcon";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function AccountPicker({
  accounts,
  value,
  onChange,
}: {
  accounts: LinkedAccount[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [q, setQ] = useState("");
  const shown = accounts.filter((a) => a.handle.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="grid gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search tracked accounts"
          className="pl-8"
          aria-label="Search tracked accounts"
        />
      </div>
      <ul className="max-h-56 divide-y overflow-y-auto rounded-lg border">
        {!shown.length && (
          <li className="px-3 py-4 text-center text-sm text-muted-foreground">
            No tracked accounts to link.
          </li>
        )}
        {shown.map((a) => (
          <li key={a.id}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
              <Checkbox
                checked={value.includes(a.id)}
                onCheckedChange={(on) =>
                  onChange(on ? [...value, a.id] : value.filter((x) => x !== a.id))
                }
                aria-label={`Link ${a.handle} (${a.platform})`}
              />
              <PlatformIcon platform={a.platform as Platform} size={20} />
              <span className="truncate">{a.handle}</span>
              <span className="ml-auto text-xs capitalize text-muted-foreground">{a.platform}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Adds a creator to the program: a new one, or a tracked creator outside it. */
export function AddCreatorDialog({
  open,
  onOpenChange,
  workspaceId,
  view,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | undefined;
  view: CreatorsOverview;
}) {
  const save = useSaveCreator(workspaceId);
  const [existing, setExisting] = useState<string>("new");
  const [name, setName] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setExisting("new");
      setName("");
      setAccountIds([]);
    }
  }, [open]);

  const picked = view.outside.find((c) => c.id === existing) ?? null;
  const accounts = useMemo(
    () => [...(picked?.accounts ?? []), ...view.freeAccounts],
    [picked, view.freeAccounts],
  );
  useEffect(() => {
    if (picked) {
      setName(picked.name);
      setAccountIds(picked.accounts.map((a) => a.id));
    }
  }, [picked]);

  async function submit() {
    try {
      await save.mutateAsync({ id: picked?.id ?? null, name, accountIds });
      toast.success(`${name} added to ${view.program?.name ?? "the program"}`);
      onOpenChange(false);
    } catch (e) {
      toast.error("Couldn't add the creator", { description: errorText(e) });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="add-creator">
        <DialogHeader>
          <DialogTitle>Add Creator</DialogTitle>
          <DialogDescription>
            To {view.program?.name}. Their linked accounts' videos earn milestones from the
            program's start.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {view.outside.length > 0 && (
            <div className="grid gap-1.5">
              <Label>Creator</Label>
              <Select value={existing} onValueChange={setExisting}>
                <SelectTrigger aria-label="Creator">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">New creator</SelectItem>
                  {view.outside.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} (tracked, not in the program)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="creator-name">Name</Label>
            <Input id="creator-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>Linked Accounts</Label>
            <AccountPicker accounts={accounts} value={accountIds} onChange={setAccountIds} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!name.trim() || save.isPending}>
            Save Creator
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The creator drawer: name, linked accounts, off-board or re-board. */
export function EditCreatorSheet({
  creator,
  onOpenChange,
  workspaceId,
  view,
}: {
  creator: Creator | null;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | undefined;
  view: CreatorsOverview;
}) {
  const save = useSaveCreator(workspaceId);
  const [mode, setMode] = useState<"view" | "edit" | "accounts">("view");
  const [name, setName] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  useEffect(() => {
    if (creator) {
      setMode("view");
      setName(creator.name);
      setAccountIds(creator.accounts.map((a) => a.id));
    }
  }, [creator]);
  if (!creator) return null;

  async function write(offboard?: boolean) {
    try {
      await save.mutateAsync({ id: creator!.id, name, accountIds, offboard });
      toast.success(
        offboard === true
          ? `${name} off-boarded`
          : offboard === false
            ? `${name} re-boarded`
            : "Creator saved",
      );
      setMode("view");
      if (offboard != null) onOpenChange(false);
    } catch (e) {
      toast.error("Couldn't save the creator", { description: errorText(e) });
    }
  }

  return (
    <Sheet open={!!creator} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md" data-testid="edit-creator">
        <SheetHeader>
          <SheetTitle>{creator.name}</SheetTitle>
          <SheetDescription>
            {creator.offboardedAt ? "Off-boarded" : "Active"} · {view.program?.name}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 flex gap-2">
          <Button
            variant={mode === "edit" ? "default" : "outline"}
            size="sm"
            onClick={() => setMode(mode === "edit" ? "view" : "edit")}
          >
            Edit
          </Button>
          {creator.offboardedAt ? (
            <Button variant="outline" size="sm" onClick={() => write(false)}>
              Re-board
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => write(true)}>
              Off-board
            </Button>
          )}
        </div>
        {mode === "edit" && (
          <div className="mt-4 grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="edit-name">Name</Label>
              <Input id="edit-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <Button onClick={() => write()} disabled={!name.trim() || save.isPending}>
              Save
            </Button>
          </div>
        )}
        <div className="mt-6 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Linked Accounts</h3>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setMode(mode === "accounts" ? "view" : "accounts")}
          >
            Edit Accounts
          </Button>
        </div>
        {mode === "accounts" ? (
          <div className="mt-3 grid gap-3">
            <AccountPicker
              accounts={[...creator.accounts, ...view.freeAccounts]}
              value={accountIds}
              onChange={setAccountIds}
            />
            <Button onClick={() => write()} disabled={save.isPending}>
              Save Accounts
            </Button>
          </div>
        ) : (
          <ul className="mt-3 divide-y rounded-lg border">
            {creator.accounts.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <PlatformIcon platform={a.platform as Platform} size={20} />
                <span className="flex-1 truncate">{a.handle}</span>
                <span className="text-xs capitalize text-muted-foreground">{a.platform}</span>
              </li>
            ))}
            {!creator.accounts.length && (
              <li className="px-3 py-4 text-center text-sm text-muted-foreground">
                No linked accounts.
              </li>
            )}
          </ul>
        )}
      </SheetContent>
    </Sheet>
  );
}
