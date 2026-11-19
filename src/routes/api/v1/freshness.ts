import { createFileRoute } from "@tanstack/react-router";
import { freshnessHandler } from "@/lib/tracking/api/http.server";

export const Route = createFileRoute("/api/v1/freshness")({
  server: { handlers: { GET: freshnessHandler } },
});
