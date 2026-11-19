import { createFileRoute } from "@tanstack/react-router";
import { sharedReadHandler } from "@/lib/tracking/api/http.server";

export const Route = createFileRoute("/api/v1/videos/$id/daily")({
  server: { handlers: { GET: sharedReadHandler("videos/$id/daily") } },
});
