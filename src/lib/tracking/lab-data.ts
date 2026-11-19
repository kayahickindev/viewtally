// The component lab's KPI strip reads the imported org series
// (tracking.org_views_series), so the tiles can be checked against the imported
// totals. Everything else in the lab reads /api/v1.

import { engagement } from "./metrics";
import { trackingDb } from "./shell-data";

interface KpiTotals {
  from: string;
  to: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  engagement: number;
}

/** The last `days` days of the imported org series, summed. */
export async function fetchLabKpis(workspaceId: string, days = 7): Promise<KpiTotals | null> {
  const { data, error } = await trackingDb()
    .from("org_views_series")
    .select("day, views_gained, likes_gained, comments_gained, shares_gained, saves_gained")
    .eq("workspace_id", workspaceId)
    .eq("granularity", "daily")
    .order("day", { ascending: false })
    .limit(days);
  if (error) throw error;
  const rows = (data ?? []) as {
    day: string;
    views_gained: number;
    likes_gained: number;
    comments_gained: number;
    shares_gained: number;
    saves_gained: number;
  }[];
  if (!rows.length) return null;
  const sum = (k: keyof (typeof rows)[number]) => rows.reduce((n, r) => n + Number(r[k]), 0);
  const t = {
    views: sum("views_gained"),
    likes: sum("likes_gained"),
    comments: sum("comments_gained"),
    shares: sum("shares_gained"),
    saves: sum("saves_gained"),
  };
  return {
    from: rows[rows.length - 1].day,
    to: rows[0].day,
    ...t,
    engagement: engagement(t),
  };
}
