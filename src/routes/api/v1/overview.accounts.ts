import { createFileRoute } from "@tanstack/react-router";
import { sharedReadHandler } from "@/lib/tracking/api/http.server";

export const Route = createFileRoute("/api/v1/overview/accounts")({
  server: { handlers: { GET: sharedReadHandler("overview/accounts") } },
});
