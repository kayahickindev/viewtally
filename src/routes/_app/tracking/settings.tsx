import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GeneralPanel } from "@/components/tracking/settings/GeneralPanel";
import { TeamPanel } from "@/components/tracking/settings/TeamPanel";
import { TrackingPage } from "@/components/tracking/TrackingPage";
import { useWorkspace } from "@/lib/workspace";
import { SETTINGS_TABS, validateSettingsSearch, type SettingsTab } from "@/lib/tracking/url-state";

// `/settings?tab=General|Team`.
export const Route = createFileRoute("/_app/tracking/settings")({
  validateSearch: validateSettingsSearch,
  component: TrackingSettings,
});

function TrackingSettings() {
  const tab = Route.useSearch().tab ?? "General";
  const navigate = useNavigate();
  const { active } = useWorkspace();
  // An unknown ?tab= reads as General; drop it from the URL too.
  const rawTab = useRouterState({ select: (s) => (s.location.search as { tab?: unknown }).tab });
  useEffect(() => {
    if (rawTab !== undefined && !(SETTINGS_TABS as readonly unknown[]).includes(rawTab))
      navigate({ to: "/tracking/settings", search: {}, replace: true });
  }, [rawTab, navigate]);
  return (
    <TrackingPage crumbs={["Settings"]}>
      <div className="px-2 py-4 sm:px-8 sm:pb-8 sm:pt-7">
        <div className="space-y-2 pb-8">
          {/* The frame's sr-only h1 names the page; this is its visible twin. */}
          <p aria-hidden className="text-2xl font-semibold text-slate-900 dark:text-slate-50">
            Settings
          </p>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
            Manage your workspace and your team
          </p>
        </div>
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Tabs
            value={tab}
            onValueChange={(t) =>
              navigate({ to: "/tracking/settings", search: { tab: t as SettingsTab } })
            }
          >
            <TabsList className="flex h-12 w-full justify-start rounded-none border-b border-border bg-transparent p-0">
              {SETTINGS_TABS.map((t) => (
                <TabsTrigger
                  key={t}
                  value={t}
                  className="h-full rounded-none border-b-2 border-transparent px-6 text-xs font-medium text-slate-600 data-[state=active]:border-slate-600 data-[state=active]:text-slate-900 dark:text-slate-400 dark:data-[state=active]:text-slate-50 data-[state=active]:bg-muted/80 data-[state=active]:shadow-none dark:data-[state=active]:border-slate-300"
                >
                  {t}
                </TabsTrigger>
              ))}
            </TabsList>
            {/* Real panels, so each tab's aria-controls points at one. */}
            <TabsContent value="General" className="mt-0">
              {active && tab === "General" && <GeneralPanel />}
            </TabsContent>
            <TabsContent value="Team" className="mt-0">
              {active && tab === "Team" && <TeamPanel workspaceId={active.id} />}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </TrackingPage>
  );
}
