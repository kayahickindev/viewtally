import { createFileRoute } from "@tanstack/react-router";
import { warmHandler } from "@/lib/tracking/api/warm.server";

// The collector's warm call after each run: service role only.
export const Route = createFileRoute("/api/v1/warm")({
  server: { handlers: { POST: warmHandler } },
});
