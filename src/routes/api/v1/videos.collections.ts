import { createFileRoute } from "@tanstack/react-router";
import { trackingWriteHandler } from "@/lib/tracking/api/http.server";
import { addToCollections } from "@/lib/tracking/api/track.server";
import { BadRequest } from "@/lib/tracking/api/scope";

const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

// Add to Collections: { videoIds, collectionIds, newCollection? }.
export const Route = createFileRoute("/api/v1/videos/collections")({
  server: {
    handlers: {
      POST: trackingWriteHandler(({ client, workspaceId, body }) => {
        if (!ids(body.videoIds).length) throw new BadRequest("videoIds required");
        return addToCollections(
          client,
          workspaceId,
          ids(body.videoIds),
          ids(body.collectionIds),
          typeof body.newCollection === "string" ? body.newCollection : undefined,
        );
      }),
    },
  },
});
