import { createFileRoute } from "@tanstack/react-router";
import { creatorsHandler } from "@/lib/tracking/payouts/http.server";

// POST: edit a creator in the program: name, linked accounts, `offboard` true or false (owner only).
export const Route = createFileRoute("/api/v1/creators/$id")({
  server: {
    handlers: {
      POST: creatorsHandler(({ api, params, body }) => api.saveCreator(params.id, body)),
    },
  },
});
