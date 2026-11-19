/// <reference types="vitest/globals" />
/* global describe, it, expect, vi */
// JsonError never returns a database message to the caller.
import { AuthError, jsonError } from "./api-auth.server";

describe("jsonError", () => {
  it("keeps an AuthError's message and status", async () => {
    const res = jsonError(new AuthError(429, "Usage limit reached. Try again later."));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: { message: "Usage limit reached. Try again later." },
    });
  });

  it("answers any other error generically and logs the detail server-side", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const detail = 'insert: duplicate key value violates unique constraint "videos_pkey"';
    const res = jsonError(new Error(detail));
    expect(res.status).toBe(500);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain("videos_pkey");
    expect(body).toContain("Something went wrong");
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).toContain("videos_pkey");
    log.mockRestore();
  });

  it("sends a 5xx AuthError through the generic message and logs the detail", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = jsonError(new AuthError(500, 'relation "workspace_members" does not exist'));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("workspace_members");
    expect(JSON.stringify(log.mock.calls)).toContain("workspace_members");
    log.mockRestore();
  });
});
