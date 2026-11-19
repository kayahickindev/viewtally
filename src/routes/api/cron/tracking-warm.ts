import { createFileRoute } from "@tanstack/react-router";
import { warmDueHandler } from "@/lib/tracking/api/warm.server";

// The recovery warm, every minute from Vercel cron when the build ran with
// TRACKING_WARM_CRON=1, or from any scheduler on another host.
export const Route = createFileRoute("/api/cron/tracking-warm")({
  server: { handlers: { GET: warmDueHandler } },
});
