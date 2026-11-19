import { createFileRoute } from "@tanstack/react-router";
import { trackingWriteHandler } from "@/lib/tracking/api/http.server";
import { trackVideos } from "@/lib/tracking/api/track.server";

// Track Videos: { links, collectionIds?, newCollection? } -> one result per unique line.
export const Route = createFileRoute("/api/v1/videos/track")({
  server: {
    handlers: {
      POST: trackingWriteHandler(({ client, workspaceId, body }) =>
        trackVideos(client, workspaceId, body),
      ),
    },
  },
});
