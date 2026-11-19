// /api/v1/creators: the bonus ledger by calendar
// posting month, computed from a CreatorsSource with the rules in ./rules.
// It computes and shows; it pays nobody and records no payment.

import { addDays } from "../../shared/day-math";
import { NotFound } from "../../shared/not-found";
import { BadRequest } from "../api/scope";
import { isoWeek, isoWeekMonday } from "../url-state";
import {
  creatorMonth,
  monthMonday,
  monthOf,
  monthsBetween,
  type Month,
  type PostInput,
  type Reading,
} from "./rules";
import type {
  Creator,
  CreatorInput,
  CreatorRow,
  CreatorsOverview,
  LinkedAccount,
  MonthSummary,
  Program,
} from "./types";

export interface VideoInfo {
  id: string;
  accountId: string;
  platform: string;
  handle: string;
  caption: string | null;
  url: string;
  /** The imported upload day where the import gave one, else uploaded_at's UTC day. */
  uploadDay: string;
}

/** Where the engine reads and writes: tracking.* in production, memory in tests. */
export interface CreatorsSource {
  today: string;
  /** The one bonus program, or null before it exists. */
  program(): Promise<Program | null>;
  creators(): Promise<Creator[]>;
  freeAccounts(): Promise<LinkedAccount[]>;
  videos(accountIds: readonly string[]): Promise<VideoInfo[]>;
  /** tracking.payout_views_at; keyed `${videoId}|${day}`. */
  readings(pairs: ReadonlyArray<readonly [string, string]>): Promise<Map<string, Reading>>;
  saveCreator(id: string | null, input: CreatorInput, offboarded: boolean | null): Promise<string>;
}

const key = (id: string, day: string) => `${id}|${day}`;
const minDay = (a: string, b: string) => (a < b ? a : b);

function validateCreator(raw: unknown): {
  name: string;
  accountIds: string[];
  offboard: boolean | null;
  moveAccounts: boolean;
} {
  const c = (raw ?? {}) as Record<string, unknown>;
  const name = typeof c.name === "string" ? c.name.trim() : "";
  if (!name) throw new BadRequest("name is required");
  if (c.accountIds != null && !Array.isArray(c.accountIds))
    throw new BadRequest("accountIds must be a list of account ids");
  const accountIds = (c.accountIds ?? []) as unknown[];
  if (!accountIds.every((x): x is string => typeof x === "string"))
    throw new BadRequest("accountIds must be a list of account ids");
  if (c.moveAccounts != null && typeof c.moveAccounts !== "boolean")
    throw new BadRequest("moveAccounts must be true or false");
  return {
    name,
    accountIds: [...new Set(accountIds)],
    offboard: typeof c.offboard === "boolean" ? c.offboard : null,
    moveAccounts: c.moveAccounts === true,
  };
}

export function createCreatorsApi(source: CreatorsSource) {
  const today = source.today;

  /** GET /creators: the program, its months and the selected month's ledger. */
  async function overview(week: string | null): Promise<CreatorsOverview> {
    const [program, creators, freeAccounts] = await Promise.all([
      source.program(),
      source.creators(),
      source.freeAccounts(),
    ]);
    const anchor = (week && isoWeekMonday(week)) || today;
    const members = program ? creators.filter((c) => c.groupId === program.id) : [];
    const outside = creators.filter((c) => !program || c.groupId !== program.id);

    const videos = await source.videos(members.flatMap((c) => c.accounts.map((a) => a.id)));
    const creatorOfAccount = new Map(
      members.flatMap((c) => c.accounts.map((a) => [a.id, c.id] as const)),
    );
    const videosOf = new Map<string, VideoInfo[]>();
    for (const v of videos) {
      const c = creatorOfAccount.get(v.accountId);
      if (c && v.uploadDay <= today) videosOf.set(c, [...(videosOf.get(c) ?? []), v]);
    }

    const first = program?.postedOnOrAfter ?? videos.map((v) => v.uploadDay).sort()[0] ?? today;
    const listed = monthsBetween(minDay(first, today), today);
    const selectedMonth = monthOf(anchor);
    const months = listed.some((m) => m.month === selectedMonth.month)
      ? listed
      : [...listed, selectedMonth];

    // One reading per post: the end of its window, or today while it is open.
    const window = program?.bonusWindowDays ?? 30;
    const pairs = videos
      .filter(
        (v) =>
          v.uploadDay <= today &&
          months.some((m) => m.start <= v.uploadDay && v.uploadDay <= m.end),
      )
      .map((v) => [v.id, minDay(addDays(v.uploadDay, window), today)] as const);
    const readings = await source.readings(pairs);
    const read = (id: string, day: string): Reading =>
      readings.get(key(id, day)) ?? { views: null, method: "missing", source: null };

    const terms = {
      postedOnOrAfter: program?.postedOnOrAfter ?? null,
      bonusWindowDays: window,
      milestones: program?.milestones ?? [],
    };
    const compute = (c: Creator, m: Month) => {
      const posts: PostInput[] = (videosOf.get(c.id) ?? [])
        .filter((v) => v.uploadDay >= m.start && v.uploadDay <= m.end)
        .map((v) => ({
          videoId: v.id,
          platform: v.platform,
          handle: v.handle,
          caption: v.caption,
          url: v.url,
          uploadDay: v.uploadDay,
          reading: read(v.id, minDay(addDays(v.uploadDay, window), today)),
        }));
      return creatorMonth(terms, posts, today);
    };

    const summaries = months.map((m): MonthSummary => {
      const per = members.map((c) => compute(c, m));
      return {
        ...m,
        week: isoWeek(monthMonday(m)),
        current: m.start <= today && today <= m.end,
        bonusCents: per.reduce((n, r) => n + r.bonusCents, 0),
        posts: per.reduce((n, r) => n + r.posts, 0),
        earningPosts: per.reduce((n, r) => n + r.earningPosts, 0),
        openWindows: per.reduce((n, r) => n + r.openWindows, 0),
        lastWindowEnd: addDays(m.end, window),
        unconfirmed: per.reduce((n, r) => n + r.unconfirmed, 0),
      };
    });
    const selected = summaries.find((m) => m.month === selectedMonth.month)!;

    const rows: CreatorRow[] = members
      .map((c) => ({ creator: c, active: !c.offboardedAt, ...compute(c, selectedMonth) }))
      .sort((a, b) => a.creator.name.localeCompare(b.creator.name));

    return {
      today,
      program,
      months: summaries.filter((m) => listed.some((l) => l.month === m.month)),
      selected,
      rows,
      outside,
      freeAccounts,
    };
  }

  /**
   * POST /creators and /creators/:id: the roster. A creator added here joins
   * the program; `offboard` true or false off-boards or re-boards them. An
   * account linked to another creator is refused (409) unless `moveAccounts`
   * is true: the ledger pays an account's past posts to its current creator.
   */
  async function saveCreator(id: string | null, raw: unknown) {
    const input = validateCreator(raw);
    const [program, creators] = await Promise.all([source.program(), source.creators()]);
    if (!program) throw new BadRequest("there is no bonus program yet");
    if (id && !creators.some((c) => c.id === id)) throw new NotFound("creator not found");
    return {
      id: await source.saveCreator(
        id,
        {
          name: input.name,
          accountIds: input.accountIds,
          groupId: program.id,
          moveAccounts: input.moveAccounts,
        },
        input.offboard,
      ),
    };
  }

  return { overview, saveCreator };
}

export type CreatorsApi = ReturnType<typeof createCreatorsApi>;
