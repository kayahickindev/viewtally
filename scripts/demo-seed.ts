#!/usr/bin/env bun
// Fills one workspace with fictional demo data so the app looks alive for
// screenshots and local work: creators, their TikTok, Instagram and Facebook
// accounts, a few hundred videos read on the collector's own schedule for 56
// days, daily rollups, collections, a bonus program with a paid month, and
// collector-run rows that keep the freshness and health indicators normal.
//
//   bun run demo:seed [--workspace="Demo Workspace"] [--seed=7] [--i-know-this-is-not-local]
//
// Every name, handle, caption and link is invented. Covers are generated SVG
// gradients uploaded to the workspace's own thumbnail bucket.
//
// The run is deterministic for a given seed (the timeline is anchored to the
// current time so the data is fresh) and idempotent: it first clears the
// workspace's tracking data and covers, then writes everything again. History
// tables refuse deletes by design, so the clear runs as the database owner
// through psql in the local stack's container (LOCAL_DB_CONTAINER, else
// supabase_db_<project_id> from supabase/config.toml).
//
// It refuses to run unless SUPABASE_URL points at a local stack. With
// --i-know-this-is-not-local it seeds a remote database too, but only into a
// workspace that has no tracking data yet.
//
// Create the user and workspace first:
//   bun scripts/bootstrap.ts --email=demo@example.com --workspace="Demo Workspace"

import { execFile } from "child_process";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { promisify } from "util";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CADENCE,
  COLLECT_HOURS,
  COLLECT_MINUTE,
  HEALTH_JOB,
  creditLines,
  creditRunway,
  localHour,
  planTier,
  type CadencePlatform,
} from "../src/lib/tracking/cadence";
import { rollupWorkspace } from "../src/lib/tracking/rollup";
import { THUMBNAIL_BUCKET } from "../src/lib/tracking/api/supabase-source";
import { serviceClient, serviceRoleKey, supabaseUrl } from "./tracking/service-client";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Days of history before now. */
const HISTORY_DAYS = 56;
/** The newest collect slot is moved to this long before now, so every band is fresh. */
const LAST_READ_AGO_MS = 18 * 60_000;
const INSERT_CHUNK = 1000;

// ---------------------------------------------------------------- arguments

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((a) => a.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
}

function isLocalUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "host.docker.internal" ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  );
}

// ---------------------------------------------------------------- randomness

/** mulberry32: small, fast and the same on every machine. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => lo + (hi - lo) * next();
  const int = (lo: number, hi: number) => Math.floor(between(lo, hi + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const normal = () => {
    const u = Math.max(next(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  const uuid = () => {
    const b = Array.from({ length: 16 }, () => Math.floor(next() * 256));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  const digits = (n: number) =>
    String(int(1, 9)) + Array.from({ length: n - 1 }, () => int(0, 9)).join("");
  return { next, between, int, pick, normal, uuid, digits };
}
type Rng = ReturnType<typeof prng>;

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ---------------------------------------------------------------- the cast

type Platform = CadencePlatform;

interface Niche {
  palette: [string, string];
  titles: string[];
  tails: string[];
  tags: string;
}

const NICHES: Record<string, Niche> = {
  baking: {
    palette: ["#f6c27a", "#c0563b"],
    titles: [
      "Brown butter cookies",
      "Sourdough for lazy people",
      "One-bowl banana bread",
      "Cinnamon rolls overnight",
      "The crinkle top brownie",
      "Focaccia you can't mess up",
      "Lemon bars, but better",
      "Three-ingredient shortbread",
      "Pie crust without tears",
      "Midnight mug cake",
    ],
    tails: [
      "Recipe in the comments",
      "Save this for the weekend",
      "My oven is tiny and it still works",
    ],
    tags: "#baking #homebaker #recipe",
  },
  travel: {
    palette: ["#5ec4d6", "#2f4a9e"],
    titles: [
      "48 hours on 60 dollars",
      "The overnight train trick",
      "Packing light for 2 weeks",
      "Free things in the old town",
      "Hostel vs. guesthouse",
      "Street food crawl budget",
      "How I find cheap flights",
      "A day in the harbor town",
      "Carry-on only, no regrets",
      "The quiet beach nobody visits",
    ],
    tails: ["Full itinerary pinned", "Would you try this?", "Budget breakdown at the end"],
    tags: "#budgettravel #travel #backpacking",
  },
  study: {
    palette: ["#b3a6f2", "#3b3486"],
    titles: [
      "Study with me, 2 hours",
      "The 25-minute rule",
      "How I take notes now",
      "Exam week reset",
      "Flashcards that stick",
      "My desk at 6 AM",
      "Stop rereading your notes",
      "Finals survival plan",
      "One page summary method",
      "Library playlist check",
    ],
    tails: ["Which one do you use?", "Part of my exam series", "Try it for one week"],
    tags: "#studytok #studytips #college",
  },
  fitness: {
    palette: ["#9be15d", "#1f7a4d"],
    titles: [
      "Park bench full body",
      "10 minutes, no equipment",
      "First pull-up progression",
      "Push-up mistakes",
      "Morning mobility flow",
      "Stair workout that hurts",
      "Leg day in the rain",
      "Core routine for beginners",
      "Rest day stretch",
      "30 days of dips, results",
    ],
    tails: ["Save it for your next session", "Form check in the comments", "Beginners start here"],
    tags: "#calisthenics #workout #fitness",
  },
  plants: {
    palette: ["#c8e6a0", "#3d6b35"],
    titles: [
      "Rescuing a droopy pothos",
      "Propagation station tour",
      "Repotting day",
      "Watering mistakes",
      "Low light plant picks",
      "My monstera, 1 year later",
      "Cuttings in water vs. soil",
      "Fungus gnat fix",
      "Shelf makeover",
      "Plant swap haul",
    ],
    tails: ["Your plants will thank you", "What should I propagate next?", "Plant care basics"],
    tags: "#planttok #houseplants #plantcare",
  },
  "budget-food": {
    palette: ["#ffd36e", "#d9480f"],
    titles: [
      "Dinner for 4 under 10 dollars",
      "Rice cooker everything",
      "Meal prep Sunday",
      "Pantry pasta",
      "Lentil curry, so cheap",
      "Leftover fried rice",
      "Five dinners, one grocery run",
      "Sheet pan chicken",
      "Soup for the whole week",
      "Breakfast burritos to freeze",
    ],
    tails: ["Prices in the video", "Feeds a family of four", "Cheap and actually good"],
    tags: "#cheapeats #mealprep #budgetmeals",
  },
  thrift: {
    palette: ["#f7a8c4", "#8b2f6b"],
    titles: [
      "Thrift flip: old curtains",
      "Turning jeans into a bag",
      "5 dollar jacket makeover",
      "Sweater to cardigan",
      "Patchwork tote",
      "Hemming without a machine",
      "Thrift haul and try-on",
      "Fixing a broken zipper",
      "Dyeing a faded shirt",
      "Lamp shade glow up",
    ],
    tails: ["Before and after at the end", "Would you wear it?", "Tutorial on my page"],
    tags: "#thriftflip #diy #sewing",
  },
  skate: {
    palette: ["#ff9a76", "#5b2a86"],
    titles: [
      "Learning kickflips at 30",
      "Ledge session",
      "Day 40 of manuals",
      "Rainy garage session",
      "New board setup",
      "Slow motion ollie",
      "Skatepark at sunrise",
      "First drop-in",
      "Trying the big stairs",
      "Bail compilation",
    ],
    tails: ["Landed it on the last try", "Progress is progress", "Who else skates alone?"],
    tags: "#skateboarding #skate #progress",
  },
  cats: {
    palette: ["#ffe0a3", "#b5651d"],
    titles: [
      "She hates Mondays too",
      "Biscuit vs. the box",
      "The 3 AM zoomies",
      "Cat tries a new bed",
      "Window watch party",
      "He learned to high five",
      "Bath day, a tragedy",
      "Two cats, one sunbeam",
      "Kitten's first snow",
      "Caught stealing socks",
    ],
    tails: ["Sound on", "She does this every day", "Tag someone with a cat like this"],
    tags: "#cats #catsoftiktok #pets",
  },
  coffee: {
    palette: ["#d9b38c", "#4a2c1d"],
    titles: [
      "Cafe latte at home",
      "Cold brew, the easy way",
      "Pour over in 3 minutes",
      "Latte art fail",
      "Iced oat cortado",
      "Hand grinder test",
      "Moka pot basics",
      "Coffee bar tour",
      "Whipped coffee revisited",
      "Espresso dial in",
    ],
    tails: ["Recipe in the caption", "No fancy machine needed", "Morning routine part 2"],
    tags: "#coffee #homebarista #latte",
  },
  desk: {
    palette: ["#a0c4ff", "#22345a"],
    titles: [
      "Desk setup under 200",
      "Cable management fix",
      "My focus routine",
      "Monitor light upgrade",
      "Small desk, big screen",
      "Week planning in 10 minutes",
      "Ergonomics I ignored",
      "Night mode desk",
      "Keyboard sound test",
      "Desk reset Sunday",
    ],
    tails: ["Links on my page", "What would you change?", "Productivity series"],
    tags: "#desksetup #productivity #wfh",
  },
  comedy: {
    palette: ["#ffe66d", "#ff6b6b"],
    titles: [
      "When the group chat goes silent",
      "Dad at the self checkout",
      "Me explaining my weekend",
      "Every office meeting",
      "Roommate rules, part 4",
      "My GPS has opinions",
      "Ordering food on the phone",
      "When the wifi drops",
      "The family photo",
      "Grocery store small talk",
    ],
    tails: ["Part 2 tomorrow", "Based on a true story", "Send this to your roommate"],
    tags: "#comedy #skit #relatable",
  },
};

interface CastAccount {
  platform: Platform;
  handle: string;
  /** Typical followers at the start of the history. */
  followers: number;
  /** Days between posts, on average. */
  everyDays: number;
  /** Days after the history starts that tracking began. */
  addedDay?: number;
  /** Days after the history starts that the account was paused. */
  pausedDay?: number;
}

interface CastCreator {
  name: string;
  niche: keyof typeof NICHES;
  inProgram: boolean;
  accounts: CastAccount[];
}

const CAST: CastCreator[] = [
  {
    name: "Juniper Vale",
    niche: "baking",
    inProgram: true,
    accounts: [
      { platform: "tiktok", handle: "juniper.vale", followers: 184_000, everyDays: 2.4 },
      { platform: "instagram", handle: "junipervale", followers: 62_000, everyDays: 4.5 },
    ],
  },
  {
    name: "Otto Brightwater",
    niche: "travel",
    inProgram: true,
    accounts: [
      { platform: "tiktok", handle: "otto.wanders", followers: 96_000, everyDays: 3 },
      { platform: "instagram", handle: "ottowanders", followers: 41_000, everyDays: 5 },
      { platform: "facebook", handle: "OttoWanders", followers: 18_500, everyDays: 6 },
    ],
  },
  {
    name: "Priya Lanternfield",
    niche: "study",
    inProgram: true,
    accounts: [{ platform: "tiktok", handle: "priya.studies", followers: 238_000, everyDays: 2.2 }],
  },
  {
    name: "Marco Fennick",
    niche: "fitness",
    inProgram: true,
    accounts: [
      { platform: "tiktok", handle: "marco.moves", followers: 57_000, everyDays: 2.8 },
      { platform: "instagram", handle: "marcomoves", followers: 33_000, everyDays: 4 },
    ],
  },
  {
    name: "Hazel Quillstone",
    niche: "plants",
    inProgram: true,
    accounts: [
      { platform: "instagram", handle: "hazel.quill", followers: 74_000, everyDays: 3.6 },
      {
        platform: "tiktok",
        handle: "hazelquill",
        followers: 21_000,
        everyDays: 3.5,
        addedDay: 22,
      },
    ],
  },
  {
    name: "Theo Larkspur",
    niche: "budget-food",
    inProgram: true,
    accounts: [
      { platform: "tiktok", handle: "theo.eats", followers: 312_000, everyDays: 2.6 },
      { platform: "facebook", handle: "TheoEatsCheap", followers: 44_000, everyDays: 5.5 },
    ],
  },
  {
    name: "Rosa Pemberwick",
    niche: "thrift",
    inProgram: true,
    accounts: [
      { platform: "tiktok", handle: "rosa.reworks", followers: 128_000, everyDays: 3.2 },
      { platform: "instagram", handle: "rosareworks", followers: 52_000, everyDays: 4.8 },
    ],
  },
  {
    name: "Kai Thornbury",
    niche: "skate",
    inProgram: true,
    accounts: [{ platform: "tiktok", handle: "kai.kickflips", followers: 39_000, everyDays: 2.9 }],
  },
  {
    name: "Mina Cobblestone",
    niche: "cats",
    inProgram: true,
    accounts: [
      { platform: "tiktok", handle: "mina.cats", followers: 421_000, everyDays: 2.5 },
      { platform: "instagram", handle: "minacatclub", followers: 118_000, everyDays: 4 },
      { platform: "facebook", handle: "MinasCatClub", followers: 66_000, everyDays: 6 },
    ],
  },
  {
    name: "Felix Ardenmoss",
    niche: "coffee",
    inProgram: true,
    accounts: [
      { platform: "instagram", handle: "felix.brews", followers: 88_000, everyDays: 3.4 },
      { platform: "tiktok", handle: "felixbrews", followers: 47_000, everyDays: 3.6 },
    ],
  },
  {
    name: "Ivy Saltmarsh",
    niche: "desk",
    inProgram: true,
    accounts: [
      {
        platform: "tiktok",
        handle: "ivysaltmarsh",
        followers: 26_000,
        everyDays: 3.1,
        addedDay: 14,
      },
    ],
  },
  {
    name: "Bram Kettleworth",
    niche: "comedy",
    inProgram: false,
    accounts: [
      { platform: "tiktok", handle: "bram.skits", followers: 152_000, everyDays: 2.7 },
      {
        platform: "facebook",
        handle: "BramSkits",
        followers: 71_000,
        everyDays: 5,
        pausedDay: 44,
      },
    ],
  },
];

/** A tracked account no creator owns: a community page the team follows. */
const UNLINKED: Array<CastAccount & { niche: keyof typeof NICHES }> = [
  {
    platform: "instagram",
    handle: "larkspur.eats",
    followers: 29_000,
    everyDays: 4.2,
    niche: "budget-food",
  },
];

/** Single videos tracked by link, without their accounts. */
const SINGLES: Array<{ handle: string; niche: keyof typeof NICHES; dayIndex: number }> = [
  { handle: "fogharbor", niche: "travel", dayIndex: 9 },
  { handle: "wrenmakes", niche: "thrift", dayIndex: 27 },
  { handle: "pebbleandpine", niche: "plants", dayIndex: 38 },
  { handle: "quillkettle", niche: "coffee", dayIndex: 49 },
];

const SONGS = [
  "Paper Lanterns - The Velvet Orchard",
  "Slow Tide - Marrow Lane",
  "Kite Season - Juniper Static",
  "Golden Hour Loop - Northbound Foxes",
  "Sunday Static - Cassette Harbor",
  "Low Clouds - The Lemon Arcade",
  "Bicycle Bells - Moss & Meridian",
  "Hum Along - Tin Cup Choir",
];

const COLLECTIONS: Array<{ name: string; handles?: string[]; singles?: boolean; picks?: number }> =
  [
    { name: "Food", handles: ["juniper.vale", "junipervale", "theo.eats"] },
    { name: "Fitness and Outdoors", handles: ["marco.moves", "kai.kickflips"] },
    { name: "Q4 Shortlist", picks: 14 },
    { name: "Found by Link", singles: true },
  ];

const PROGRAM = {
  name: "Creator Bonus",
  currency: "USD",
  bonusWindowDays: 30,
  milestones: [
    { views: 50_000, cents: 2_500 },
    { views: 150_000, cents: 7_500 },
    { views: 500_000, cents: 20_000 },
    { views: 1_000_000, cents: 40_000 },
  ],
};

// ---------------------------------------------------------------- the model

interface Counts {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number | null;
}

interface SeedVideo {
  id: string;
  accountKey: string | null;
  accountId: string | null;
  platform: Platform;
  handle: string;
  externalId: string;
  url: string;
  uploadedAt: number;
  caption: string;
  title: string;
  palette: [string, string];
  durationSec: number;
  sound: string | null;
  mode: "account" | "single";
  /** Views it settles at. */
  final: number;
  /** Hours for the first lift to mostly play out. */
  tau: number;
  /** A breakout's second lift: its center and width in hours, or null. */
  surge: { at: number; width: number } | null;
  rates: { likes: number; comments: number; shares: number; saves: number };
  reads: Array<{ at: number; c: Counts }>;
}

interface SeedAccount {
  key: string;
  id: string;
  creatorIndex: number | null;
  platform: Platform;
  handle: string;
  externalId: string;
  followers: number;
  following: number;
  priorLikes: number;
  everyDays: number;
  addedAt: number;
  pausedAt: number | null;
  niche: Niche;
  videos: SeedVideo[];
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Cumulative counts `hours` after upload: a fast first lift, a slow tail, and a breakout's second lift. */
function countsAt(v: SeedVideo, hours: number): Counts {
  const h = Math.max(hours, 0);
  const first = 1 - Math.exp(-h / v.tau);
  const tail = Math.min(h / (24 * 45), 1);
  let share: number;
  if (v.surge) {
    const s0 = sigmoid(-v.surge.at / v.surge.width);
    const surge = (sigmoid((h - v.surge.at) / v.surge.width) - s0) / (1 - s0);
    share = 0.12 * first + 0.8 * surge + 0.08 * tail;
  } else share = 0.86 * first + 0.14 * tail;
  const views = Math.floor(v.final * share);
  return {
    views,
    likes: Math.floor(views * v.rates.likes),
    comments: Math.floor(views * v.rates.comments),
    shares: Math.floor(views * v.rates.shares),
    saves: v.platform === "tiktok" ? Math.floor(views * v.rates.saves) : null,
  };
}

/** A public TikTok page read rounds big counts; the demo keeps exact ones the rollup trusts. */
function exactTikTok(views: number): number {
  return views >= 10_000 && views % 100 === 0 ? views + 1 : views;
}

const sourceOf = (p: Platform) => (p === "tiktok" ? "public" : "scrapecreators");

function videoUrl(platform: Platform, handle: string, externalId: string): string {
  switch (platform) {
    case "tiktok":
      return `https://www.tiktok.com/@${handle}/video/${externalId}`;
    case "instagram":
      return `https://www.instagram.com/reel/${externalId}/`;
    case "facebook":
      return `https://www.facebook.com/reel/${externalId}`;
  }
}

const SHORTCODE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

function buildCast(rng: Rng, start: number) {
  const accounts: SeedAccount[] = [];
  const all = [
    ...CAST.flatMap((c, i) =>
      c.accounts.map((a) => ({ a, creatorIndex: i as number | null, niche: c.niche })),
    ),
    ...UNLINKED.map((a) => ({ a, creatorIndex: null, niche: a.niche })),
  ];
  for (const { a, creatorIndex, niche } of all) {
    const key = `${a.platform}:${a.handle}`;
    accounts.push({
      key,
      id: rng.uuid(),
      creatorIndex,
      platform: a.platform,
      handle: a.handle,
      externalId: rng.digits(a.platform === "tiktok" ? 19 : a.platform === "instagram" ? 11 : 15),
      followers: a.followers,
      following: rng.int(80, 900),
      priorLikes: Math.round(a.followers * rng.between(9, 26)),
      everyDays: a.everyDays,
      addedAt: start + (a.addedDay ?? 0) * DAY - rng.int(2, 20) * HOUR,
      pausedAt: a.pausedDay != null ? start + a.pausedDay * DAY + rng.int(1, 10) * HOUR : null,
      niche: NICHES[niche],
      videos: [],
    });
  }
  return accounts;
}

function makeVideo(
  rng: Rng,
  opts: {
    platform: Platform;
    handle: string;
    account: SeedAccount | null;
    niche: Niche;
    uploadedAt: number;
    titleIndex: number;
    followers: number;
    mode: "account" | "single";
  },
): SeedVideo {
  const { platform, handle, niche } = opts;
  const round = Math.floor(opts.titleIndex / niche.titles.length);
  const base = niche.titles[opts.titleIndex % niche.titles.length];
  const title = round ? `${base}, pt. ${round + 1}` : base;
  const caption = `${title}. ${rng.pick(niche.tails)} ${niche.tags}`;
  const externalId =
    platform === "tiktok"
      ? `7${rng.digits(18)}`
      : platform === "instagram"
        ? `D${Array.from({ length: 10 }, () => SHORTCODE[rng.int(0, SHORTCODE.length - 1)]).join("")}`
        : rng.digits(16);
  // Typical reach scales with followers; most videos land near the account's
  // median and a few break out far past it.
  const reach = { tiktok: 0.42, instagram: 0.3, facebook: 0.16 }[platform];
  const breakout = rng.next() < (platform === "tiktok" ? 0.05 : 0.035);
  const final = Math.max(
    900,
    Math.round(
      opts.followers * reach * Math.exp(0.6 * rng.normal()) * (breakout ? rng.between(5, 13) : 1),
    ),
  );
  return {
    id: rng.uuid(),
    accountKey: opts.account?.key ?? null,
    accountId: opts.account?.id ?? null,
    platform,
    handle,
    externalId,
    url: videoUrl(platform, handle, externalId),
    uploadedAt: opts.uploadedAt,
    caption,
    title,
    palette: niche.palette,
    durationSec: rng.int(7, 74),
    sound:
      platform === "facebook"
        ? null
        : rng.next() < 0.55
          ? `original sound - ${handle}`
          : rng.pick(SONGS),
    mode: opts.mode,
    final,
    tau: rng.between(12, 44),
    surge: breakout ? { at: rng.between(28, 130), width: rng.between(7, 18) } : null,
    rates: {
      likes: rng.between(0.045, 0.115),
      comments: rng.between(0.0018, 0.0075),
      shares: rng.between(0.002, 0.013),
      saves: rng.between(0.003, 0.016),
    },
    reads: [],
  };
}

function buildVideos(rng: Rng, accounts: SeedAccount[], start: number, now: number) {
  const singles: SeedVideo[] = [];
  for (const a of accounts) {
    let titleIndex = rng.int(0, a.niche.titles.length - 1);
    // Posting days with some jitter; uploads land in the creator's evening, UTC.
    for (let t = start + rng.between(0, a.everyDays) * DAY; t < now - 3 * HOUR; ) {
      const day = Math.floor(t / DAY) * DAY;
      const uploadedAt = day + rng.between(13, 23.5) * HOUR;
      const stop = a.pausedAt ?? now - 3 * HOUR;
      if (uploadedAt >= a.addedAt - 2 * DAY && uploadedAt < stop)
        a.videos.push(
          makeVideo(rng, {
            platform: a.platform,
            handle: a.handle,
            account: a,
            niche: a.niche,
            uploadedAt,
            titleIndex: titleIndex++,
            followers: a.followers,
            mode: "account",
          }),
        );
      t += Math.max(0.8, a.everyDays * rng.between(0.55, 1.45)) * DAY;
    }
  }
  for (const s of SINGLES) {
    const uploadedAt = start + s.dayIndex * DAY + rng.between(14, 22) * HOUR;
    if (uploadedAt >= now - 6 * HOUR) continue;
    singles.push(
      makeVideo(rng, {
        platform: "tiktok",
        handle: s.handle,
        account: null,
        niche: NICHES[s.niche],
        uploadedAt,
        titleIndex: rng.int(0, 9),
        followers: rng.int(30_000, 160_000),
        mode: "single",
      }),
    );
  }
  return singles;
}

// ---------------------------------------------------------------- the collector

interface RunRow {
  job: string;
  source: string | null;
  status: "ok";
  started_at: string;
  heartbeat_at: string;
  finished_at: string;
  accounts_seen: number;
  videos_seen: number;
  snapshots_written: number;
  error_count: number;
  errors: string[];
  credits_used: number;
}

interface AccountRead {
  account: SeedAccount;
  at: number;
}

/**
 * Plays the collector's schedule (cadence.ts planTier) over the history: every
 * slot, each platform reads the tier that is due, and every video in that
 * tier gets a reading. Times are shifted so the newest slot sits just before now.
 */
function simulateCollector(
  rng: Rng,
  accounts: SeedAccount[],
  singles: SeedVideo[],
  start: number,
  now: number,
) {
  const slots: number[] = [];
  for (let t = Math.ceil(start / HOUR) * HOUR + COLLECT_MINUTE * 60_000; t <= now; t += HOUR)
    if (COLLECT_HOURS.includes(localHour(new Date(t)))) slots.push(t);
  const shift = now - LAST_READ_AGO_MS - slots[slots.length - 1];
  const runs: RunRow[] = [];
  const accountReads: AccountRead[] = [];
  const lastRuns: Record<string, Date> = {};
  const creditRuns: Array<{ job: string; startedAt: string; credits: number; errors: string[] }> =
    [];
  let balance = 64_000;
  const platforms: Platform[] = ["tiktok", "instagram", "facebook"];

  for (const slot of slots) {
    let slotAccounts = 0;
    let slotVideos = 0;
    let clock = slot + shift + rng.int(5, 40) * 1000;
    for (const platform of platforms) {
      const tier = planTier(platform, new Date(slot), lastRuns);
      if (!tier) continue;
      const startedAt = clock;
      const live = accounts.filter(
        (a) => a.platform === platform && a.addedAt <= slot && (a.pausedAt ?? Infinity) > slot,
      );
      let read = 0;
      for (const a of live) {
        clock += rng.int(2, 9) * 1000;
        accountReads.push({ account: a, at: clock });
      }
      const videos = [
        ...live.flatMap((a) => a.videos),
        ...(platform === "tiktok" ? singles : []),
      ].filter(
        (v) =>
          v.uploadedAt < clock - 20 * 60_000 &&
          (tier.windowDays === null || slot - v.uploadedAt <= tier.windowDays * DAY),
      );
      for (const v of videos) {
        clock += rng.int(400, 2600);
        const c = countsAt(v, (clock - v.uploadedAt) / HOUR);
        if (platform === "tiktok") c.views = exactTikTok(c.views);
        v.reads.push({ at: clock, c });
        read++;
      }
      const credits = platform === "tiktok" ? 0 : live.length * 2 + read;
      balance -= credits;
      const finishedAt = clock + rng.int(20, 90) * 1000;
      const row: RunRow = {
        job: tier.job,
        source: sourceOf(platform),
        status: "ok",
        started_at: new Date(startedAt).toISOString(),
        heartbeat_at: new Date(finishedAt).toISOString(),
        finished_at: new Date(finishedAt).toISOString(),
        accounts_seen: live.length,
        videos_seen: videos.length,
        snapshots_written: read + live.length,
        error_count: 0,
        errors: [],
        credits_used: credits,
      };
      runs.push(row);
      creditRuns.push({ job: tier.job, startedAt: row.started_at, credits, errors: [] });
      lastRuns[tier.job] = new Date(slot);
      slotAccounts += live.length;
      slotVideos += videos.length;
      clock = finishedAt + rng.int(3, 15) * 1000;
    }
    // The collect's own health row, with the credit note the collector writes.
    const healthAt = new Date(clock + 4000);
    const recent = creditRuns.filter((r) => Date.parse(r.startedAt) > healthAt.getTime() - 8 * DAY);
    const note = creditLines(creditRunway({ runs: recent, read: balance, now: healthAt }));
    runs.push({
      job: HEALTH_JOB,
      source: null,
      status: "ok",
      started_at: new Date(slot + shift).toISOString(),
      heartbeat_at: healthAt.toISOString(),
      finished_at: healthAt.toISOString(),
      accounts_seen: slotAccounts,
      videos_seen: slotVideos,
      snapshots_written: 0,
      error_count: 0,
      errors: note,
      credits_used: 0,
    });
    creditRuns.push({
      job: HEALTH_JOB,
      startedAt: new Date(slot + shift).toISOString(),
      credits: 0,
      errors: note,
    });
  }
  return { runs, accountReads };
}

// ---------------------------------------------------------------- covers

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && (line + " " + word).length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.slice(0, 4);
}

/**
 * A 9:16 placeholder cover: the niche's gradient, two soft shapes and the title.
 * The title sits in the lower third, under the play button the app draws in the
 * middle of a cover, and its size shrinks so the longest line fits the width.
 */
function coverSvg(v: Pick<SeedVideo, "title" | "palette" | "handle" | "id">): string {
  const [top, bottom] = v.palette;
  const n = parseInt(v.id.slice(0, 6), 16);
  const cx = 60 + (n % 240);
  const cy = 120 + ((n >> 8) % 260);
  const lines = wrap(v.title, 13);
  // Bold Helvetica averages about 0.6 em per character; 296 is the width inside the margins.
  const longest = Math.max(...lines.map((l) => l.length));
  const fontSize = Math.min(40, Math.floor(296 / (longest * 0.6)));
  const lineHeight = Math.round(fontSize * 1.18);
  const y0 = 545 - (lines.length - 1) * lineHeight;
  const text = lines
    .map(
      (l, i) =>
        `<text x="32" y="${y0 + i * lineHeight}" font-size="${fontSize}" font-weight="800">${xml(l)}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="640" viewBox="0 0 360 640">
<defs><linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>
<rect width="360" height="640" fill="url(#g)"/>
<circle cx="${cx}" cy="${cy}" r="150" fill="#ffffff" opacity="0.16"/>
<circle cx="${360 - cx / 2}" cy="${cy + 170}" r="90" fill="#000000" opacity="0.08"/>
<g font-family="Helvetica Neue, Helvetica, Arial, sans-serif" fill="#ffffff">${text}
<text x="32" y="590" font-size="22" font-weight="600" opacity="0.85">@${xml(v.handle)}</text></g>
</svg>`;
}

// ---------------------------------------------------------------- database

const execFileAsync = promisify(execFile);

function localDbContainer(): string {
  if (process.env.LOCAL_DB_CONTAINER) return process.env.LOCAL_DB_CONTAINER;
  const config = readFileSync(
    fileURLToPath(new URL("../supabase/config.toml", import.meta.url)),
    "utf8",
  );
  const id = /^project_id\s*=\s*"([^"]+)"/m.exec(config)?.[1];
  if (!id) throw new Error("set LOCAL_DB_CONTAINER: no project_id in supabase/config.toml");
  return `supabase_db_${id}`;
}

async function psql(text: string): Promise<string> {
  const container = localDbContainer();
  const run = execFileAsync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1"],
    { encoding: "utf8", maxBuffer: 16 << 20 },
  );
  run.child.stdin!.end(text);
  try {
    return (await run).stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(
      `psql in container ${container} failed (is the local stack running? set LOCAL_DB_CONTAINER to its db container): ${err.stderr?.trim() || err.message}`,
    );
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Clears every tracking row of the workspace, the history tables' delete guards included. */
async function clearLocal(workspaceId: string) {
  if (!UUID.test(workspaceId)) throw new Error(`not a workspace id: ${workspaceId}`);
  const ws = `'${workspaceId}'`;
  const tracking = [
    "snapshot_exclusions",
    "payout_lines",
    "payout_periods",
    "video_daily",
    "video_snapshots",
    "account_snapshots",
    "collection_items",
    "collection_accounts",
    "collections",
    "sync_runs",
    "org_views_series",
    "videos",
    "creator_accounts",
    "creators",
    "creator_groups",
  ];
  await psql(`begin;
-- Owner-only bypass of the history guards (forbid_delete) for this one transaction.
set local session_replication_role = replica;
create temp table demo_videos on commit drop as select id from tracking.videos where workspace_id = ${ws};
${tracking.map((t) => `delete from tracking.${t} where workspace_id = ${ws};`).join("\n")}
delete from tracking_cache.lens_dirty where video_id in (select id from demo_videos);
delete from tracking_cache.lens_rows where video_id in (select id from demo_videos);
delete from tracking_cache.lens_videos where workspace_id = ${ws};
delete from tracking_cache.video_reads where workspace_id = ${ws};
delete from tracking_cache.catalog_marks where workspace_id = ${ws};
delete from tracking_cache.catalog_base where workspace_id = ${ws};
delete from tracking_cache.responses where workspace_id = ${ws};
-- What a truncate does (tracking.lens_mark_all): every server instance rereads
-- its catalog in full, so a running app drops the cleared rows.
update tracking_cache.lens_generation set gen = gen + 1;
commit;`);
}

async function hasTrackingData(db: ReturnType<SupabaseClient["schema"]>, workspaceId: string) {
  for (const table of ["creator_accounts", "videos", "creators", "creator_groups", "sync_runs"]) {
    const { count, error } = await db
      .from(table)
      .select("*", { count: "exact", head: true })
      .eq("workspace_id", workspaceId);
    if (error) throw new Error(`${table}: ${error.message}`);
    if ((count ?? 0) > 0) return true;
  }
  return false;
}

async function insertAll(
  db: ReturnType<SupabaseClient["schema"]>,
  table: string,
  rows: Record<string, unknown>[],
) {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { error } = await db.from(table).insert(rows.slice(i, i + INSERT_CHUNK));
    if (error) throw new Error(`insert ${table}: ${error.message}`);
  }
}

async function clearCovers(client: SupabaseClient, workspaceId: string) {
  const bucket = client.storage.from(THUMBNAIL_BUCKET);
  for (;;) {
    const { data, error } = await bucket.list(workspaceId, { limit: 1000 });
    if (error) throw new Error(`list covers: ${error.message}`);
    if (!data?.length) return;
    const { error: rm } = await bucket.remove(data.map((f) => `${workspaceId}/${f.name}`));
    if (rm) throw new Error(`remove covers: ${rm.message}`);
    if (data.length < 1000) return;
  }
}

async function uploadCovers(client: SupabaseClient, workspaceId: string, videos: SeedVideo[]) {
  const bucket = client.storage.from(THUMBNAIL_BUCKET);
  const queue = [...videos];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let v = queue.shift(); v; v = queue.shift()) {
        const { error } = await bucket.upload(`${workspaceId}/${v.id}.svg`, coverSvg(v), {
          contentType: "image/svg+xml",
          upsert: true,
          cacheControl: "3600",
        });
        if (error) throw new Error(`upload cover: ${error.message}`);
      }
    }),
  );
}

// ---------------------------------------------------------------- main

const iso = (t: number) => new Date(t).toISOString();
const utcDay = (t: number) => iso(t).slice(0, 10);

async function main() {
  const url = supabaseUrl();
  const local = isLocalUrl(url);
  if (!local && !process.argv.includes("--i-know-this-is-not-local"))
    throw new Error(
      `refusing to seed ${new URL(url).host}: SUPABASE_URL is not a local stack. Pass --i-know-this-is-not-local to seed it anyway.`,
    );
  const workspaceName = arg("workspace") || "Demo Workspace";
  const seed = Number(arg("seed") ?? 7);
  if (!Number.isFinite(seed)) throw new Error("--seed must be a number");

  const client = serviceClient(await serviceRoleKey());
  const db = client.schema("tracking");

  const found = await client.from("workspaces").select("id").eq("name", workspaceName);
  if (found.error) throw new Error(`workspaces: ${found.error.message}`);
  if ((found.data?.length ?? 0) !== 1)
    throw new Error(
      found.data?.length
        ? `more than one workspace is named "${workspaceName}"`
        : `no workspace named "${workspaceName}": run bun scripts/bootstrap.ts --email=demo@example.com --workspace="${workspaceName}" first`,
    );
  const workspaceId = found.data![0].id as string;

  if (await hasTrackingData(db, workspaceId)) {
    if (!local)
      throw new Error(
        `"${workspaceName}" already has tracking data. History tables refuse deletes, so a remote workspace is seeded only while empty.`,
      );
    console.log(`clearing the existing data of "${workspaceName}"`);
    await clearLocal(workspaceId);
  }
  await clearCovers(client, workspaceId);

  const now = Date.now();
  const start = now - HISTORY_DAYS * DAY;
  const rng = prng(hashSeed(`${seed}:${workspaceId}`));
  const accounts = buildCast(rng, start);
  const singles = buildVideos(rng, accounts, start, now);
  const { runs, accountReads } = simulateCollector(rng, accounts, singles, start, now);
  const videos = [...accounts.flatMap((a) => a.videos), ...singles].filter((v) => v.reads.length);
  const byKey = new Map(accounts.map((a) => [a.key, a]));

  // Program and creators.
  const programId = rng.uuid();
  await insertAll(db, "creator_groups", [
    {
      id: programId,
      workspace_id: workspaceId,
      name: PROGRAM.name,
      currency: PROGRAM.currency,
      bonus_window_days: PROGRAM.bonusWindowDays,
      milestones: PROGRAM.milestones,
      created_at: iso(start - 3 * DAY),
    },
  ]);
  const creatorIds = CAST.map(() => rng.uuid());
  await insertAll(
    db,
    "creators",
    CAST.map((c, i) => ({
      id: creatorIds[i],
      workspace_id: workspaceId,
      name: c.name,
      group_id: c.inProgram ? programId : null,
      created_at: iso(start - 2 * DAY + i * HOUR),
    })),
  );
  await insertAll(
    db,
    "creator_accounts",
    accounts.map((a) => ({
      id: a.id,
      workspace_id: workspaceId,
      creator_id: a.creatorIndex === null ? null : creatorIds[a.creatorIndex],
      platform: a.platform,
      handle: a.handle,
      external_id: a.externalId,
      source: sourceOf(a.platform),
      status: a.pausedAt ? "paused" : "active",
      tracking_started_at: iso(a.addedAt),
      created_at: iso(a.addedAt),
      views_basis: a.platform === "instagram" ? "instagram_only" : "unverified",
      views_basis_note: a.platform === "instagram" ? "no Facebook cross-post profile" : null,
      crosspost_checked_at: a.platform === "instagram" ? iso(a.addedAt + HOUR) : null,
    })),
  );

  // Videos, with their covers in the private bucket.
  await uploadCovers(client, workspaceId, videos);
  await insertAll(
    db,
    "videos",
    videos.map((v) => ({
      id: v.id,
      workspace_id: workspaceId,
      account_id: v.accountId,
      platform: v.platform,
      external_id: v.externalId,
      url: v.url,
      uploaded_at: iso(v.uploadedAt),
      caption: v.caption,
      duration_seconds: v.durationSec,
      sound: v.sound,
      tracking_mode: v.mode,
      first_seen_at: iso(v.reads[0].at),
      created_at: iso(v.reads[0].at),
      thumbnail_path: `${workspaceId}/${v.id}.svg`,
      thumbnail_cached_at: iso(v.reads[0].at + 60_000),
      crosspost_checked_at: v.platform === "instagram" ? iso(v.reads[0].at) : null,
    })),
  );

  // Readings, oldest first, as the collector writes them.
  const snapshots = videos
    .flatMap((v) =>
      v.reads.map((r) => ({
        workspace_id: workspaceId,
        video_id: v.id,
        captured_at: iso(r.at),
        source: sourceOf(v.platform),
        views: r.c.views,
        views_ig_only: v.platform === "instagram" ? r.c.views : null,
        likes: r.c.likes,
        comments: r.c.comments,
        shares: r.c.shares,
        saves: r.c.saves,
      })),
    )
    .sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));
  await insertAll(db, "video_snapshots", snapshots);

  // Profile reads: followers grow with the account's own views.
  const accountSnapshots = accountReads.map(({ account: a, at }) => {
    const live = a.videos.filter((v) => v.uploadedAt < at);
    const views = live.reduce((n, v) => n + countsAt(v, (at - v.uploadedAt) / HOUR).views, 0);
    const likes = live.reduce((n, v) => n + countsAt(v, (at - v.uploadedAt) / HOUR).likes, 0);
    const days = (at - start) / DAY;
    return {
      workspace_id: workspaceId,
      account_id: a.id,
      captured_at: iso(at),
      source: sourceOf(a.platform),
      followers: Math.round(a.followers * (1 + 0.0015 * days) + views * 0.0016),
      following: a.following + Math.floor(days / 9),
      // The collector tracks every video an account posts.
      post_count: live.length,
      likes_total: a.priorLikes + likes,
    };
  });
  await insertAll(db, "account_snapshots", accountSnapshots);
  await insertAll(
    db,
    "sync_runs",
    runs.map((r) => ({ workspace_id: workspaceId, ...r })),
  );

  // Collections: two by account, one hand-picked, one of the singles.
  const collectionAccounts: Record<string, unknown>[] = [];
  const collectionItems: Record<string, unknown>[] = [];
  const collectionRows = COLLECTIONS.map((c) => {
    const id = rng.uuid();
    const createdAt = start + rng.int(1, 12) * DAY;
    for (const h of c.handles ?? [])
      for (const a of accounts.filter((x) => x.handle === h))
        collectionAccounts.push({
          workspace_id: workspaceId,
          collection_id: id,
          account_id: a.id,
          added_at: iso(createdAt),
        });
    const picked = c.singles
      ? singles.filter((v) => v.reads.length)
      : c.picks
        ? [...videos]
            .filter((v) => v.mode === "account")
            .sort((a, b) => b.final - a.final)
            .filter((_, i) => i % 3 === 1)
            .slice(0, c.picks)
        : [];
    for (const v of picked)
      collectionItems.push({
        workspace_id: workspaceId,
        collection_id: id,
        video_id: v.id,
        added_at: iso(Math.max(createdAt, v.reads[0].at)),
      });
    return { id, workspace_id: workspaceId, name: c.name, created_at: iso(createdAt) };
  });
  await insertAll(db, "collections", collectionRows);
  await insertAll(db, "collection_accounts", collectionAccounts);
  await insertAll(db, "collection_items", collectionItems);

  // The bonus ledger: each month whose pay day has passed is paid, one line per
  // post that reached a milestone by its day-30 reading.
  const today = utcDay(now);
  const periods: Record<string, unknown>[] = [];
  const lines: Record<string, unknown>[] = [];
  const programVideos = videos.filter((v) => {
    const a = v.accountKey ? byKey.get(v.accountKey) : null;
    return v.mode === "account" && a?.creatorIndex != null && CAST[a.creatorIndex].inProgram;
  });
  for (let m = new Date(`${utcDay(start).slice(0, 7)}-01T00:00:00Z`); ; ) {
    const startsOn = utcDay(m.getTime());
    const next = new Date(m);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const endsOn = utcDay(next.getTime() - DAY);
    const paysOn = new Date(m);
    paysOn.setUTCMonth(paysOn.getUTCMonth() + 2);
    if (utcDay(paysOn.getTime()) > today) break;
    const periodId = rng.uuid();
    periods.push({
      id: periodId,
      workspace_id: workspaceId,
      starts_on: startsOn,
      ends_on: endsOn,
      status: "paid",
      notes: `Paid ${utcDay(paysOn.getTime())}`,
      created_at: iso(paysOn.getTime() - 2 * DAY),
    });
    for (const v of programVideos) {
      const day = utcDay(v.uploadedAt);
      if (day < startsOn || day > endsOn) continue;
      const dayEnd = Date.parse(`${day}T00:00:00Z`) + (PROGRAM.bonusWindowDays + 1) * DAY;
      const reading = [...v.reads].reverse().find((r) => r.at < dayEnd);
      const views = reading?.c.views ?? 0;
      const reached = [...PROGRAM.milestones].reverse().find((ms) => views >= ms.views);
      if (!reached) continue;
      const a = byKey.get(v.accountKey!)!;
      lines.push({
        workspace_id: workspaceId,
        period_id: periodId,
        creator_id: creatorIds[a.creatorIndex!],
        video_id: v.id,
        kind: "bonus_tier",
        views,
        amount_cents: reached.cents,
        memo: `${reached.views >= 1_000_000 ? `${reached.views / 1_000_000}M` : `${reached.views / 1000}K`} views by day ${PROGRAM.bonusWindowDays}`,
      });
    }
    m = next;
  }
  await insertAll(db, "payout_periods", periods);
  await insertAll(db, "payout_lines", lines);

  // Daily rows and the lens store, with the collector's own rollup.
  const rolled = await rollupWorkspace(client, workspaceId);
  if (rolled.lensErrors.length) console.warn(`lens refresh: ${rolled.lensErrors[0]}`);
  // Planner statistics for the bulk load, as autovacuum would gather them.
  if (local)
    await psql(
      "analyze tracking.videos, tracking.video_snapshots, tracking.video_daily, tracking.account_snapshots, tracking.creator_accounts, tracking.sync_runs;",
    );

  const breakouts = videos.filter((v) => v.surge).length;
  console.log(
    `seeded "${workspaceName}" (${workspaceId}): ${CAST.length} creators, ${accounts.length} accounts, ${videos.length} videos (${breakouts} breakouts), ${snapshots.length} readings, ${accountSnapshots.length} profile reads, ${runs.length} collector runs, ${collectionRows.length} collections, ${lines.length} paid bonus lines; ${rolled.rowsWritten} daily rows`,
  );
  if (process.env.WORKSPACE_ID && process.env.WORKSPACE_ID !== workspaceId)
    console.warn(`note: WORKSPACE_ID is set to another workspace (${process.env.WORKSPACE_ID})`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
