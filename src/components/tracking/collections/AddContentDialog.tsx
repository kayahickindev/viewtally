// "Add content to “Lima” collection": Add Existing
// Accounts, Add Existing Videos and Track & Add. Checking a row adds it,
// unchecking a member removes it, and nothing is written until Apply
// Changes. An account brings every video it posts, now and later; a video
// joins on its own.

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { fetchAccounts, fetchVideos, trackVideos } from "@/lib/tracking/api/client";
import { trackAccountLinks } from "@/lib/tracking/api/accounts-client";
import type { AccountRow, VideoRow } from "@/lib/tracking/api/types";
import {
  applyMembership,
  changeCount,
  useCollectionMembers,
  type MembershipChange,
} from "@/lib/tracking/collections";
import { formatCompact } from "@/lib/tracking/format";
import type { CollectionRow } from "@/lib/tracking/shell-data";
import { parseLines, parseLink } from "@/lib/tracking/links";
import { firstNumbersNote } from "@/lib/tracking/first-numbers";
import { cn } from "@/lib/utils";
import { PlatformIcon } from "../PlatformIcon";
import { Thumbnail } from "../Thumbnail";

type Tab = "accounts" | "videos" | "track";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "Add 2 accounts · Remove 1 video", or "Nothing to change yet". */
export function describeChange(c: MembershipChange): string {
  const parts = [
    c.addAccounts.length && `Add ${plural(c.addAccounts.length, "account")}`,
    c.addVideos.length && `Add ${plural(c.addVideos.length, "video")}`,
    c.removeAccounts.length && `Remove ${plural(c.removeAccounts.length, "account")}`,
    c.removeVideos.length && `Remove ${plural(c.removeVideos.length, "video")}`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Nothing to change yet";
}

/** The change between the saved members and the checked rows. */
export function diffMembers(
  saved: { accountIds: readonly string[]; videoIds: readonly string[] },
  checked: { accountIds: ReadonlySet<string>; videoIds: ReadonlySet<string> },
): MembershipChange {
  const sa = new Set(saved.accountIds);
  const sv = new Set(saved.videoIds);
  return {
    addAccounts: [...checked.accountIds].filter((id) => !sa.has(id)),
    removeAccounts: saved.accountIds.filter((id) => !checked.accountIds.has(id)),
    addVideos: [...checked.videoIds].filter((id) => !sv.has(id)),
    removeVideos: saved.videoIds.filter((id) => !checked.videoIds.has(id)),
  };
}

function AddContentPanel({
  workspaceId,
  collection,
  onApplied,
  initialTab = "accounts",
}: {
  workspaceId: string;
  collection: CollectionRow;
  onApplied: () => void;
  initialTab?: Tab;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const members = useCollectionMembers(collection.id);
  const [accounts, setAccounts] = useState<Set<string>>(new Set());
  const [videos, setVideos] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!members.data) return;
    setAccounts(new Set(members.data.accountIds));
    setVideos(new Set(members.data.videoIds));
  }, [members.data]);

  const change = members.data
    ? diffMembers(members.data, { accountIds: accounts, videoIds: videos })
    : diffMembers({ accountIds: [], videoIds: [] }, { accountIds: new Set(), videoIds: new Set() });
  const n = changeCount(change);

  const apply = async () => {
    setBusy(true);
    try {
      await applyMembership(workspaceId, collection.id, change);
      toast.success(
        describeChange(change)
          .replace(/^Add/, "Added")
          .replace(/· Remove/g, "· Removed"),
      );
      await members.refetch();
      onApplied();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3" data-testid="add-content">
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as Tab)}
        className="flex min-h-0 min-w-0 flex-col"
      >
        <TabsList className="w-fit max-w-full overflow-x-auto">
          <TabsTrigger value="accounts">Add Existing Accounts</TabsTrigger>
          <TabsTrigger value="videos">Add Existing Videos</TabsTrigger>
          <TabsTrigger value="track">Track &amp; Add</TabsTrigger>
        </TabsList>
        <TabsContent value="accounts" className="mt-3 min-w-0">
          <AccountPicker
            workspaceId={workspaceId}
            checked={accounts}
            onToggle={(id, on) => setAccounts((s) => toggle(s, id, on))}
            onSet={setAccounts}
          />
        </TabsContent>
        <TabsContent value="videos" className="mt-3 min-w-0">
          <VideoPicker
            workspaceId={workspaceId}
            checked={videos}
            onToggle={(id, on) => setVideos((s) => toggle(s, id, on))}
            onSet={setVideos}
          />
        </TabsContent>
        <TabsContent value="track" className="mt-3 min-w-0">
          <TrackAndAdd
            workspaceId={workspaceId}
            collection={collection}
            onTracked={async (accountIds) => {
              if (accountIds.length)
                await applyMembership(workspaceId, collection.id, {
                  addAccounts: accountIds,
                  removeAccounts: [],
                  addVideos: [],
                  removeVideos: [],
                });
              await members.refetch();
              onApplied();
            }}
          />
        </TabsContent>
      </Tabs>
      {tab !== "track" && (
        <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
          <div className="min-w-0">
            <p className="text-sm font-medium" data-testid="change-summary">
              {describeChange(change)}
            </p>
            <p className="text-xs text-muted-foreground">
              {n
                ? "Accounts bring every video they post; removing keeps the history."
                : `Select or deselect ${tab === "accounts" ? "accounts" : "videos"} to see available actions`}
            </p>
          </div>
          <Button onClick={apply} disabled={!n || busy} data-testid="apply-changes">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Apply Changes
          </Button>
        </div>
      )}
    </div>
  );
}

function PickerSearch({
  value,
  onChange,
  placeholder,
  advanced,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  advanced: React.ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="pl-9"
        />
      </div>
      {advanced}
    </div>
  );
}

function Advanced({
  onAll,
  onNone,
  onlySelected,
  setOnlySelected,
}: {
  onAll: () => void;
  onNone: () => void;
  onlySelected: boolean;
  setOnlySelected: (v: boolean) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">Advanced</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onAll}>Select all shown</DropdownMenuItem>
        <DropdownMenuItem onSelect={onNone}>Deselect all shown</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={onlySelected} onCheckedChange={setOnlySelected}>
          Only show selected
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const LIST = "h-72 overflow-y-auto rounded-xl border border-border p-1";

function AccountPicker({
  workspaceId,
  checked,
  onToggle,
  onSet,
}: {
  workspaceId: string;
  checked: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  onSet: (s: Set<string>) => void;
}) {
  const [q, setQ] = useState("");
  const [onlySelected, setOnlySelected] = useState(false);
  const rows = useQuery({
    queryKey: ["tracking-api", "accounts", workspaceId],
    queryFn: () => fetchAccounts(workspaceId),
    staleTime: 5 * 60_000,
  });
  const shown = useMemo(
    () =>
      (rows.data ?? []).filter(
        (a: AccountRow) =>
          a.username.toLowerCase().includes(q.trim().toLowerCase().replace(/^@/, "")) &&
          (!onlySelected || checked.has(a.id)),
      ),
    [rows.data, q, onlySelected, checked],
  );
  return (
    <div className="space-y-2">
      <PickerSearch
        value={q}
        onChange={setQ}
        placeholder="Search accounts..."
        advanced={
          <Advanced
            onAll={() => onSet(new Set([...checked, ...shown.map((a) => a.id)]))}
            onNone={() =>
              onSet(new Set([...checked].filter((id) => !shown.some((a) => a.id === id))))
            }
            onlySelected={onlySelected}
            setOnlySelected={setOnlySelected}
          />
        }
      />
      <div className={LIST} data-testid="account-picker">
        {rows.isLoading && <p className="p-3 text-sm text-muted-foreground">Loading accounts...</p>}
        {rows.isError && <p className="p-3 text-sm text-destructive">Couldn't load accounts</p>}
        {rows.data && !shown.length && (
          <p className="p-3 text-sm text-muted-foreground">No accounts match.</p>
        )}
        {shown.map((a) => (
          <label
            key={a.id}
            className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted"
          >
            <Checkbox
              checked={checked.has(a.id)}
              onCheckedChange={(v) => onToggle(a.id, v === true)}
              aria-label={`${a.username} (${a.platform})`}
            />
            <PlatformIcon platform={a.platform} size={22} />
            <span className="truncate text-sm">{a.username}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {plural(a.videosTracked, "video")}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

function VideoPicker({
  workspaceId,
  checked,
  onToggle,
  onSet,
}: {
  workspaceId: string;
  checked: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  onSet: (s: Set<string>) => void;
}) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [onlySelected, setOnlySelected] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const ids = onlySelected ? [...checked] : undefined;
  const rows = useQuery({
    queryKey: ["tracking-api", "videos", workspaceId, "picker", debounced, ids],
    queryFn: () =>
      onlySelected && !ids!.length
        ? Promise.resolve({ rows: [] as VideoRow[], total: 0 })
        : fetchVideos(workspaceId, { search: debounced || undefined, videoIds: ids }, 0, 100),
    staleTime: 60_000,
  });
  const shown = rows.data?.rows ?? [];
  return (
    <div className="space-y-2">
      <PickerSearch
        value={q}
        onChange={setQ}
        placeholder="Caption, @account, link or ID"
        advanced={
          <Advanced
            onAll={() => onSet(new Set([...checked, ...shown.map((v) => v.id)]))}
            onNone={() =>
              onSet(new Set([...checked].filter((id) => !shown.some((v) => v.id === id))))
            }
            onlySelected={onlySelected}
            setOnlySelected={setOnlySelected}
          />
        }
      />
      <div className={LIST} data-testid="video-picker">
        {rows.isLoading && <p className="p-3 text-sm text-muted-foreground">Loading videos...</p>}
        {rows.isError && <p className="p-3 text-sm text-destructive">Couldn't load videos</p>}
        {rows.data && !shown.length && (
          <p className="p-3 text-sm text-muted-foreground">No videos match.</p>
        )}
        {shown.map((v) => (
          <label
            key={v.id}
            className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted"
          >
            <Checkbox
              checked={checked.has(v.id)}
              onCheckedChange={(c) => onToggle(v.id, c === true)}
              aria-label={v.caption || v.url}
            />
            <Thumbnail
              src={v.thumbnailUrl}
              className="h-10 w-[22px] shrink-0"
              iconClassName="h-3 w-3"
            />
            <PlatformIcon platform={v.platform} size={20} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{v.caption || v.url}</span>
              <span className="block truncate text-xs text-muted-foreground">
                @{v.account.username}
              </span>
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {formatCompact(v.views)} views
            </span>
          </label>
        ))}
        {rows.data && rows.data.total > shown.length && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Showing {shown.length} of {rows.data.total}. Search to find others.
          </p>
        )}
      </div>
    </div>
  );
}

/** Paste profile or video links: profiles are tracked and join as accounts, videos as videos. */
function TrackAndAdd({
  workspaceId,
  collection,
  onTracked,
}: {
  workspaceId: string;
  collection: CollectionRow;
  onTracked: (accountIds: string[]) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const lines = useMemo(
    () =>
      parseLines(text).map(({ line, parsed }) => ({
        line,
        kind: parsed.ok ? parsed.kind : ("invalid" as const),
      })),
    [text],
  );
  const accounts = lines.filter((l) => l.kind === "account");
  const videos = lines.filter((l) => l.kind === "video");
  const invalid = lines.filter((l) => l.kind === "invalid");
  const ready = accounts.length + videos.length;

  const submit = async () => {
    setBusy(true);
    try {
      const accountIds: string[] = [];
      if (accounts.length) {
        const res = await trackAccountLinks(
          workspaceId,
          accounts.map((a) => a.line),
        );
        accountIds.push(...res.flatMap((r) => (r.accountId ? [r.accountId] : [])));
      }
      let addedVideos = 0;
      let stoppedVideos = 0;
      const addedPlatforms: string[] = [];
      if (videos.length) {
        const res = await trackVideos(workspaceId, {
          links: videos.map((v) => v.line).join("\n"),
          collectionIds: [collection.id],
        });
        addedVideos = res.results.filter((r) => r.videoId).length;
        stoppedVideos = res.results.filter((r) => r.status === "stopped").length;
        for (const r of res.results) {
          const link = r.status === "added" ? parseLink(r.line) : null;
          if (link?.ok) addedPlatforms.push(link.platform);
        }
      }
      await onTracked(accountIds);
      if (!accountIds.length && !addedVideos && stoppedVideos) {
        toast.error(`Nothing added to ${collection.name}`, {
          description: `${plural(stoppedVideos, "video")} of a stopped account: restore it from All Accounts to see its videos`,
        });
        return;
      }
      toast.success(
        `Added ${[
          accountIds.length && plural(accountIds.length, "account"),
          addedVideos && plural(addedVideos, "video"),
        ]
          .filter(Boolean)
          .join(" and ")} to ${collection.name}`,
        {
          description:
            [
              stoppedVideos &&
                `${plural(stoppedVideos, "video")} of a stopped account left out (restore it from All Accounts to see its videos)`,
              firstNumbersNote(addedPlatforms),
            ]
              .filter(Boolean)
              .join(" · ") || undefined,
        },
      );
      setText("");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={8}
        aria-label="Links to track and add"
        placeholder={
          "www.tiktok.com/@sample.creator\nwww.instagram.com/sample.creator/\nwww.tiktok.com/@user/video/7300000000000000000"
        }
      />
      {lines.length > 0 && (
        <ul className="max-h-28 space-y-0.5 overflow-y-auto text-xs" data-testid="track-lines">
          {lines.map((l) => (
            <li
              key={l.line}
              className={cn(
                "truncate",
                l.kind === "invalid" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {l.kind === "account"
                ? "Account"
                : l.kind === "video"
                  ? "Video"
                  : "Not a link we read"}
              {": "}
              {l.line}
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {lines.length
            ? `${lines.length} unique${invalid.length ? ` · ${invalid.length} skipped` : ""}`
            : "Profile links add the account and every video it posts; video links add that video."}
        </p>
        <Button onClick={submit} disabled={!ready || busy} data-testid="track-and-add-submit">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Track &amp; Add{ready ? ` (${ready})` : ""}
        </Button>
      </div>
    </div>
  );
}

export function AddContentDialog({
  workspaceId,
  collection,
  onClose,
  onChanged,
}: {
  workspaceId: string;
  collection: CollectionRow;
  onClose: () => void;
  onChanged: () => void;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl [&>*]:min-w-0" data-testid="add-content-dialog">
        <DialogHeader>
          <DialogTitle className="text-xl">
            Add content to “{collection.name}” collection
          </DialogTitle>
          <DialogDescription className="sr-only">
            Add or remove accounts and videos in this collection.
          </DialogDescription>
        </DialogHeader>
        <AddContentPanel workspaceId={workspaceId} collection={collection} onApplied={onChanged} />
      </DialogContent>
    </Dialog>
  );
}
