import { Outlet, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useWorkspace, type Workspace } from "@/lib/workspace";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  readSidebarCookie,
} from "@/components/ui/sidebar";
import { AppSidebar, WorkspaceLogo } from "@/components/tracking/AppSidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { TRACKING_BASE } from "@/lib/tracking/url-state";
import { BRAND } from "@/lib/brand";

export function AppShell() {
  const { workspaces, active, setActive } = useWorkspace();
  const navigate = useNavigate();
  // The cookie is read once on mount; SSR renders expanded, like shadcn's default.
  const [defaultOpen] = useState(() => readSidebarCookie(true));

  const startNewWorkspace = () =>
    navigate({ to: "/tracking/workspaces", search: { create: true } });
  // Teammates are invited from Settings > Team.
  const inviteTeammate = () =>
    navigate({ to: `${TRACKING_BASE}/settings`, search: { tab: "Team" } });

  return (
    <SidebarProvider defaultOpen={defaultOpen} className="h-svh overflow-hidden">
      <AppSidebar
        workspaces={workspaces}
        active={active}
        setActive={setActive}
        startNewWorkspace={startNewWorkspace}
        onInvite={inviteTeammate}
      />
      <SidebarInset className="min-w-0 overflow-hidden">
        <MobileTopBar active={active} />
        <main className="flex-1 overflow-auto">
          <Outlet />
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}

/** Phone width: the shadcn Sheet behind a visible trigger. */
function MobileTopBar({ active }: { active: Workspace | null }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:hidden">
      <SidebarTrigger className="h-9 w-9" aria-label="Open navigation" />
      <WorkspaceLogo workspace={active} size={24} />
      <span className="truncate text-sm font-semibold">{active?.name ?? BRAND.name}</span>
    </header>
  );
}

/**
 * While auth and the workspace resolve, the shell's own shape with skeletons,
 * instead of a bare spinner on a blank page.
 */
export function FullPageLoader() {
  return (
    <div className="flex h-svh bg-background" aria-busy aria-label="Loading">
      <div className="hidden w-56 shrink-0 flex-col gap-1 bg-sidebar p-2 md:flex">
        <div className="flex h-12 items-center gap-2 p-2">
          <Skeleton className="h-10 w-10 rounded-lg" />
          <div className="space-y-1.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-2.5 w-14" />
          </div>
        </div>
        <div className="mt-2 space-y-2 px-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-6 w-full" />
          ))}
        </div>
      </div>
      <div className="flex-1 p-2 md:my-px md:mr-2 md:rounded-md md:border md:border-border">
        <Skeleton className="h-9 w-full max-w-2xl" />
        <Skeleton className="mt-4 h-64 w-full" />
      </div>
    </div>
  );
}
