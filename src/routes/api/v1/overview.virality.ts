import { createFileRoute } from "@tanstack/react-router";
import { sharedReadHandler } from "@/lib/tracking/api/http.server";

export const Route = createFileRoute("/api/v1/overview/virality")({
  server: { handlers: { GET: sharedReadHandler("overview/virality") } },
});
