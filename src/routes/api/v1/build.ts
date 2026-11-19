import { createFileRoute } from "@tanstack/react-router";
import { buildHandler } from "@/lib/tracking/api/http.server";

// The deployment that answers.
export const Route = createFileRoute("/api/v1/build")({
  server: { handlers: { GET: buildHandler } },
});
