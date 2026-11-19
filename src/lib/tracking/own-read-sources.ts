// The snapshot sources our own collectors write: a read by one of them is "our
// own read". Imported snapshots are not. The one TypeScript copy
//; SQL keeps its own in tracking.video_own_reads,
// tracking.own_read_source and tracking.videos_without_own_read, and
// own-read-sources.test.ts fails if any of them differs from this list.
// Changing the list also needs a migration that runs
//   select tracking.video_reads_recompute(array(select id from tracking.videos));
// since tracking_cache.video_reads is kept with it (20261031100000_catalog_marks.sql).

export const OWN_READ_SOURCES = ["public", "scrapecreators", "ig_graph", "tiktok_display"] as const;
