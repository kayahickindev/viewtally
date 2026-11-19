import { createFileRoute } from "@tanstack/react-router";
import { sharedReadHandler } from "@/lib/tracking/api/http.server";

export const Route = createFileRoute("/api/v1/sounds")({
  server: { handlers: { GET: sharedReadHandler("sounds") } },
});
