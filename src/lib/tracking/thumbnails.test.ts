import { describe, expect, it } from "vitest";
import { cacheThumbnails, thumbnailPath, type FetchImage, type ThumbnailStore } from "./thumbnails";

const WS = "ws-1";

function memoryStore(pending: { videoId: string; sourceUrl: string }[]) {
  const uploads = new Map<string, { bytes: number; type: string }>();
  const marked = new Map<string, string>();
  const store: ThumbnailStore = {
    pending: async (limit) => pending.filter((p) => !marked.has(p.videoId)).slice(0, limit),
    upload: async (path, body, type) => void uploads.set(path, { bytes: body.byteLength, type }),
    markCached: async (id, path) => void marked.set(id, path),
  };
  return { store, uploads, marked };
}

const image =
  (type: string | null, bytes = 1200, status = 200): FetchImage =>
  async () => ({
    ok: status < 400,
    status,
    contentType: type,
    body: new ArrayBuffer(bytes),
  });

describe("cacheThumbnails", () => {
  it("copies each cover once into {workspace}/{video}.{ext} and marks it", async () => {
    const { store, uploads, marked } = memoryStore([
      { videoId: "v1", sourceUrl: "https://p16.tiktokcdn-us.com/a?x-expires=1" },
      { videoId: "v2", sourceUrl: "https://p16.tiktokcdn-us.com/b" },
    ]);
    const r = await cacheThumbnails(WS, store, image("image/jpeg; charset=binary"));
    expect(r).toEqual({ cached: 2, failed: [] });
    expect([...uploads.keys()].sort()).toEqual(["ws-1/v1.jpg", "ws-1/v2.jpg"]);
    expect(marked.get("v1")).toBe("ws-1/v1.jpg");
    // A second run finds nothing left to copy.
    expect(await cacheThumbnails(WS, store, image("image/jpeg"))).toEqual({
      cached: 0,
      failed: [],
    });
  });

  it("keeps the platform's image type in the path", () => {
    expect(thumbnailPath(WS, "v", "image/webp")).toBe("ws-1/v.webp");
    expect(thumbnailPath(WS, "v", "image/x-unknown")).toBe("ws-1/v.jpg");
  });

  it("leaves expired links, non-images and oversized bodies pending, with a reason", async () => {
    for (const [fetcher, reason] of [
      [image("image/jpeg", 1200, 403), "HTTP 403"],
      [image("text/html"), "not an allowed image (text/html)"],
      [image("image/jpeg", 3 * 1024 * 1024), `size ${3 * 1024 * 1024}`],
      [image("image/jpeg", 0), "size 0"],
    ] as const) {
      const { store, marked } = memoryStore([
        { videoId: "v1", sourceUrl: "https://p16.tiktokcdn-us.com/x" },
      ]);
      const r = await cacheThumbnails(WS, store, fetcher);
      expect(r.failed).toEqual([{ videoId: "v1", reason }]);
      expect(marked.size).toBe(0);
    }
  });
});
