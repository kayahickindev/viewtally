// Shapes of /api/v1/creators. Money is in cents,
// days are UTC YYYY-MM-DD.

import type { Milestone, Month, PostLine } from "./rules";

/** The one bonus program, read-only: written by the server. */
export interface Program {
  id: string;
  name: string;
  currency: string;
  postedOnOrAfter: string | null;
  bonusWindowDays: number;
  milestones: Milestone[];
}

export interface LinkedAccount {
  id: string;
  platform: "tiktok" | "instagram" | "youtube" | "facebook";
  handle: string;
}

export interface Creator {
  id: string;
  name: string;
  /** The program the creator is in, or null. */
  groupId: string | null;
  offboardedAt: string | null;
  accounts: LinkedAccount[];
}

/** What a roster write carries; the server puts the creator in the program. */
export interface CreatorInput {
  name: string;
  accountIds: string[];
  groupId: string | null;
  /** Take accounts that are linked to another creator; without it they are refused. */
  moveAccounts?: boolean;
}

export interface MonthSummary extends Month {
  /** The `?week=` that opens this month. */
  week: string;
  current: boolean;
  bonusCents: number;
  posts: number;
  earningPosts: number;
  openWindows: number;
  /** The last window of the month's posts closes at the end of this day. */
  lastWindowEnd: string;
  unconfirmed: number;
}

export interface CreatorRow {
  creator: Creator;
  active: boolean;
  posts: number;
  earningPosts: number;
  /** Day-30 (or to-date) views of the month's posts. */
  views: number;
  bonusCents: number;
  /** Posts whose 30-day window is still open: their milestone may still rise. */
  openWindows: number;
  /** Closed windows whose day-30 count is not confirmed by a read after it. */
  unconfirmed: number;
  lines: PostLine[];
}

export interface CreatorsOverview {
  today: string;
  program: Program | null;
  /** Every month from the program's start to today, newest first. */
  months: MonthSummary[];
  selected: MonthSummary;
  rows: CreatorRow[];
  /** Creators not in the program. */
  outside: Creator[];
  /** Tracked accounts not linked to any creator, for Add Creator and Edit Accounts. */
  freeAccounts: LinkedAccount[];
}
