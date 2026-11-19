import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRightLeft,
  CheckCircle2,
  CircleHelp,
  Loader2,
  Plus,
  UserRound,
} from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { linksFromCsv, parseLines, type ParsedLine } from "@/lib/tracking/links";
import { PLATFORM_LABEL } from "@/lib/tracking/format";
import { cn } from "@/lib/utils";
import { MultiSelectFilter, type MultiSelectOption } from "./MultiSelectFilter";

/** The textarea's placeholder: one example link per platform. */
export const BULK_UPLOAD_PLACEHOLDER = [
  "www.tiktok.com/@sample.creator",
  "www.instagram.com/sample.creator/",
  "www.facebook.com/samplecreatorpage",
].join("\n");

export interface BulkUploadSubmit {
  text: string;
  lines: ParsedLine[];
  collectionIds: string[];
  newCollection?: string;
}

/**
 * "Add Links in Bulk", shared by Track Videos and
 * Track Accounts. Lines are de-duplicated into "n unique" and the button reads
 * "Start Tracking (n)". Each line is checked as you type: its
 * platform and kind, or why it cannot be tracked. `accepts` names the kind this
 * dialog tracks; lines of the other kind stay listed with a pointer to the page
 * that tracks them and do not count.
 */
export function BulkUploadDialog({
  open,
  onOpenChange,
  accepts,
  collections,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accepts: "video" | "account";
  collections: readonly MultiSelectOption[];
  onSubmit: (s: BulkUploadSubmit) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [newName, setNewName] = useState<string | null>(null);
  const [pendingNew, setPendingNew] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const lines = useMemo(() => parseLines(text), [text]);
  const trackable = lines.filter((l) => l.parsed.ok && l.parsed.kind === accepts);
  const other = accepts === "video" ? "All Accounts" : "All Videos";

  const reset = () => {
    setText("");
    setPicked([]);
    setNewName(null);
    setPendingNew(null);
  };

  async function start() {
    setBusy(true);
    try {
      await onSubmit({
        text,
        lines: trackable,
        collectionIds: picked,
        newCollection: pendingNew ?? undefined,
      });
      reset();
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  }

  const collectionOptions = pendingNew
    ? [...collections, { value: `new:${pendingNew}`, label: `${pendingNew} (new)` }]
    : collections;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!busy) onOpenChange(o);
      }}
    >
      {/* The dialog: 446 px, 16 px corners, a 16 px title
          over a full-width rule, 14 px copy, the help icon on the right and an inset
          rule over the footer. */}
      <DialogContent
        className="max-w-[446px] gap-0 p-0 sm:rounded-2xl"
        data-testid="bulk-upload-dialog"
      >
        <DialogHeader className="border-b border-slate-100 px-4 py-3 dark:border-border">
          <DialogTitle className="text-base font-semibold">Add Links in Bulk</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 px-4 pb-5 pt-3">
          <div className="flex items-start justify-between gap-4">
            <DialogDescription className="text-sm font-medium leading-[21px] text-slate-600 dark:text-slate-300">
              Paste one or more links from TikTok, Instagram or Facebook.
            </DialogDescription>
            <Tooltip>
              <TooltipTrigger asChild>
                <CircleHelp
                  className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                  aria-label="Help"
                />
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                One link per line. Video links track that video; profile links track the account. A
                CSV's link cells are read the same way.
              </TooltipContent>
            </Tooltip>
          </div>

          <div className="relative">
            <Textarea
              aria-label="Links, one per line"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={BULK_UPLOAD_PLACEHOLDER}
              // It opens focused, ready for a paste; the edge darkens instead of
              // a ring, so the dialog opens calm.
              className="min-h-[140px] resize-y rounded-lg border-border pb-8 text-sm font-medium text-slate-800 placeholder:text-stone-400 dark:placeholder:text-slate-500 focus-visible:border-slate-400 focus-visible:ring-0 md:text-sm dark:text-slate-100 dark:focus-visible:border-slate-500"
            />
            <button
              type="button"
              onClick={() => file.current?.click()}
              className="absolute bottom-2 right-3 text-sm font-medium text-muted-foreground hover:text-foreground hover:underline"
            >
              Upload CSV
            </button>
            <input
              ref={file}
              type="file"
              accept=".csv,text/csv,text/plain"
              className="hidden"
              data-testid="bulk-upload-csv"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const links = linksFromCsv(await f.text());
                setText((t) => [t.trim(), links].filter(Boolean).join("\n"));
                e.target.value = "";
              }}
            />
          </div>

          {lines.length > 0 && (
            <div className="space-y-2">
              <p
                className="flex items-center gap-1 text-xs text-muted-foreground"
                data-testid="bulk-upload-count"
              >
                <ArrowRightLeft className="h-3 w-3" aria-hidden />
                {trackable.length} unique
              </p>
              <ul
                className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2 text-xs"
                aria-label="Checked links"
              >
                {lines.map((l) => {
                  const p = l.parsed;
                  const good = p.ok && p.kind === accepts;
                  return (
                    <li key={l.line} className="flex items-start gap-2" data-valid={good}>
                      {good ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      ) : p.ok ? (
                        <UserRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{l.line}</span>
                      <span
                        className={cn(
                          "shrink-0",
                          // Slate-700 holds 4.5:1 even over the dialog's blurred wash (axe).
                          p.ok ? "text-slate-700 dark:text-slate-300" : "text-destructive",
                        )}
                      >
                        {p.ok
                          ? good
                            ? `${PLATFORM_LABEL[p.platform]} ${p.kind}`
                            : `${PLATFORM_LABEL[p.platform]} ${p.kind}: track it from ${other}`
                          : p.reason}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Collections</p>
            {newName == null ? (
              <div className="flex items-center gap-2">
                <MultiSelectFilter
                  placeholder="Add to collections"
                  options={collectionOptions}
                  value={pendingNew ? [...picked, `new:${pendingNew}`] : picked}
                  onChange={(next) => {
                    setPicked(next.filter((v) => !v.startsWith("new:")));
                    if (pendingNew && !next.includes(`new:${pendingNew}`)) setPendingNew(null);
                  }}
                  confirm={false}
                  clearable={false}
                  searchPlaceholder="Search collections..."
                  upDown
                  className="h-9 flex-1 border-slate-300 text-xs dark:border-input [&_span.truncate]:text-foreground"
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 border-slate-300 px-3 text-xs dark:border-input"
                  onClick={() => setNewName("")}
                >
                  <Plus className="h-3.5 w-3.5" />
                  New
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Input
                  autoFocus
                  aria-label="New collection name"
                  placeholder="Collection name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="h-8"
                />
                <Button
                  size="sm"
                  disabled={!newName.trim()}
                  onClick={() => {
                    setPendingNew(newName.trim());
                    setNewName(null);
                  }}
                >
                  Create
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setNewName(null)}>
                  Cancel
                </Button>
              </div>
            )}
          </div>

          <DialogFooter className="!mt-5 border-t border-border pt-3">
            {/* Disabled is shadcn's slate-900 at half strength. */}
            <Button
              onClick={start}
              disabled={!trackable.length || busy}
              className="h-9 px-6 text-sm disabled:bg-slate-900 disabled:text-white disabled:opacity-50 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 dark:disabled:opacity-100"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {trackable.length ? `Start Tracking (${trackable.length})` : "Start Tracking"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
