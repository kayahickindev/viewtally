import { createFileRoute } from "@tanstack/react-router";
import { creatorsHandler } from "@/lib/tracking/payouts/http.server";

// GET: the bonus ledger (program, months, the ?week= month's rows and lines).
// POST: add a creator to the program (workspace owner only).
export const Route = createFileRoute("/api/v1/creators")({
  server: {
    handlers: {
      GET: creatorsHandler(({ api, query }) => api.overview(query.get("week"))),
      POST: creatorsHandler(({ api, body }) => api.saveCreator(null, body)),
    },
  },
});
