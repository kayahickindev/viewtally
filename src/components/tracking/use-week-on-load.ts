import { useEffect } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";

/** Adds `?week=2026-W44` to a creators URL on load, replacing history. */
export function useWeekOnLoad(week: string) {
  const navigate = useNavigate();
  const urlHasWeek = useRouterState({ select: (s) => /[?&]week=/.test(s.location.href) });
  useEffect(() => {
    if (!urlHasWeek)
      navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, week }),
        replace: true,
      });
  }, [urlHasWeek, week, navigate]);
}
