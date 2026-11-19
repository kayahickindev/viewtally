import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./auth";
import type { TeamRole } from "./tracking/api/team.types";

export interface Workspace {
  id: string;
  name: string;
  role: TeamRole;
  onboardingCompletedAt: string | null;
  logoUrl: string | null;
}

interface Ctx {
  workspaces: Workspace[];
  active: Workspace | null;
  setActive: (id: string) => void;
  loading: boolean;
  refresh: () => Promise<void>;
}

const WCtx = createContext<Ctx>({
  workspaces: [],
  active: null,
  setActive: () => {},
  loading: true,
  refresh: async () => {},
});

const STORAGE_KEY = "vt.active-workspace";

const getStoredWorkspace = () => {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

const setStoredWorkspace = (id: string) => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {}
};

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeId, setActiveId] = useState<string | null>(() => getStoredWorkspace());
  const [loading, setLoading] = useState(true);
  // Whose workspaces are in state. Until it matches the signed-in user the list
  // is stale, so `loading` stays true: a member opening a deep link must not
  // look like a user with no workspace for one render (that sent them to
  // onboarding, which bounced them home and lost the URL).
  const [loadedFor, setLoadedFor] = useState<string | null | undefined>(undefined);

  const refresh = useCallback(async () => {
    if (!user) {
      setWorkspaces([]);
      setLoadedFor(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const { data, error } = await supabase
      .from("workspace_members")
      .select("role, workspaces(id, name, onboarding_completed_at, logo_url)")
      .eq("user_id", user.id);
    if (!error && data) {
      const ws = data
        .map(
          (r: any) =>
            r.workspaces && {
              id: r.workspaces.id,
              name: r.workspaces.name,
              role: r.role,
              onboardingCompletedAt: r.workspaces.onboarding_completed_at ?? null,
              logoUrl: r.workspaces.logo_url ?? null,
            },
        )
        .filter(Boolean) as Workspace[];
      setWorkspaces(ws);
      if (ws.length && (!activeId || !ws.find((w) => w.id === activeId))) {
        setActiveId(ws[0].id);
        setStoredWorkspace(ws[0].id);
      }
    }
    setLoadedFor(user.id);
    setLoading(false);
  }, [user, activeId]);

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const setActive = (id: string) => {
    setActiveId(id);
    setStoredWorkspace(id);
  };

  const active = workspaces.find((w) => w.id === activeId) ?? null;

  return (
    <WCtx.Provider
      value={{
        workspaces,
        active,
        setActive,
        loading: loading || loadedFor !== (user?.id ?? null),
        refresh,
      }}
    >
      {children}
    </WCtx.Provider>
  );
}

export const useWorkspace = () => useContext(WCtx);
