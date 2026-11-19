import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useWorkspace } from "@/lib/workspace";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The zone label: "+00:00 Coordinated Universal Time (UTC)". */
export function zoneLabel(zone: string, at: Date = new Date()): string {
  try {
    const part = (style: "longOffset" | "long") =>
      new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: style })
        .formatToParts(at)
        .find((p) => p.type === "timeZoneName")?.value ?? "";
    const offset = part("longOffset").replace(/^GMT/, "") || "+00:00";
    return `${offset} ${part("long")} (${zone})`;
  } catch {
    return zone;
  }
}

/** Every IANA zone the browser knows, UTC first (the default). */
function timezoneOptions(extra?: string): string[] {
  const zones = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.(
    "timeZone",
  ) ?? ["America/New_York", "America/Los_Angeles", "Europe/London"];
  const all = new Set(["UTC", ...zones]);
  if (extra) all.add(extra);
  return [...all];
}

/** Settings > General, cut to what the app uses: the workspace name and timezone. Owners edit; members read. */
export function GeneralPanel() {
  const { active, refresh } = useWorkspace();
  const qc = useQueryClient();
  const id = active!.id;
  const canEdit = active!.role === "owner";
  // The timezone column is not in the generated types, and not in the workspace context.
  const row = useQuery({
    queryKey: ["workspace-general", id],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("workspaces")
        .select("name, timezone")
        .eq("id", id)
        .single();
      if (error) throw error;
      return data as { name: string; timezone: string };
    },
  });
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (row.data) {
      setName(row.data.name);
      setTimezone(row.data.timezone);
    }
  }, [row.data]);
  const zones = useMemo(() => timezoneOptions(row.data?.timezone), [row.data?.timezone]);
  const dirty = !!row.data && (name.trim() !== row.data.name || timezone !== row.data.timezone);

  async function save() {
    setSaving(true);
    try {
      const { error } = await (supabase as any)
        .from("workspaces")
        .update({ name: name.trim(), timezone })
        .eq("id", id);
      if (error) throw error;
      toast.success("Workspace settings saved");
      await qc.invalidateQueries({ queryKey: ["workspace-general", id] });
      await refresh();
    } catch (e) {
      toast.error("Couldn't save", { description: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 p-4 sm:p-8" data-testid="general-panel">
      <div>
        <h2 className="text-xl font-semibold text-slate-600 dark:text-slate-300">
          Workspace Settings
        </h2>
        {!canEdit && (
          <p className="text-sm text-muted-foreground">Only an admin can change these.</p>
        )}
      </div>
      {row.isError ? (
        // Never a savable blank form: no fields until the row loads.
        <div role="alert" className="space-y-3 rounded-lg border border-border p-4">
          <p className="text-sm text-destructive">
            Couldn&apos;t load the workspace settings: {errorText(row.error)}
          </p>
          <Button size="sm" variant="outline" onClick={() => row.refetch()}>
            Retry
          </Button>
        </div>
      ) : !row.data ? (
        <div className="space-y-4" data-testid="general-loading" aria-busy>
          {["Workspace Name", "Workspace Timezone"].map((l) => (
            <div key={l} className="space-y-1.5">
              <p className="text-xs font-medium leading-3 text-slate-600 dark:text-slate-400">
                {l}
              </p>
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="space-y-1.5">
            <Label
              htmlFor="workspace-name"
              className="text-xs font-medium leading-3 text-slate-600 dark:text-slate-400"
            >
              Workspace Name
            </Label>
            <Input
              id="workspace-name"
              value={name}
              maxLength={80}
              disabled={!canEdit}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label
              htmlFor="workspace-timezone"
              className="text-xs font-medium leading-3 text-slate-600 dark:text-slate-400"
            >
              Workspace Timezone
            </Label>
            <Select value={timezone} onValueChange={setTimezone} disabled={!canEdit}>
              <SelectTrigger id="workspace-timezone" aria-label="Workspace Timezone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {zones.map((z) => (
                  <SelectItem key={z} value={z}>
                    {zoneLabel(z)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {canEdit && (
            <Button disabled={!dirty || !name.trim() || saving} onClick={save}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Save Changes
            </Button>
          )}
        </>
      )}
    </section>
  );
}
