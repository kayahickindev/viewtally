import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { useAuth } from "@/lib/auth";
import { useWorkspace } from "@/lib/workspace";
import { AppShell, FullPageLoader } from "@/components/AppShell";

export const Route = createFileRoute("/_app")({
  component: AppLayout,
});

function AppLayout() {
  const { user, loading } = useAuth();
  const { active, workspaces, loading: wsLoading } = useWorkspace();
  const navigate = useNavigate();
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });

  // Keep the page so sign-in can return to it. The effect runs
  // again while the router is already on /auth; that run must not overwrite
  // the return path with /auth itself.
  useEffect(() => {
    if (!loading && !user && !here.startsWith("/auth"))
      navigate({ to: "/auth", search: { redirect: here } });
  }, [loading, user, navigate, here]);

  // No workspace yet: the workspaces page opens with its create dialog.
  // That page lives under this layout, so it renders with no active workspace.
  const onWorkspaces = here.startsWith("/tracking/workspaces");
  useEffect(() => {
    if (!loading && user && !wsLoading && workspaces.length === 0 && !onWorkspaces) {
      navigate({ to: "/tracking/workspaces", search: { create: true } });
    }
  }, [loading, user, wsLoading, workspaces.length, onWorkspaces, navigate]);

  if (loading || wsLoading) return <FullPageLoader />;
  if (!user) return <FullPageLoader />;
  if (workspaces.length === 0) return onWorkspaces ? <AppShell /> : <FullPageLoader />;
  if (!active) return <FullPageLoader />;
  return <AppShell />;
}
