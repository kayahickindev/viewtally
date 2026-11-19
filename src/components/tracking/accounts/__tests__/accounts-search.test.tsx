import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { validateAccountsSearch } from "@/routes/_app/tracking/accounts";
import { useCanonicalSearch } from "@/lib/tracking/accounts-view";

describe("All Accounts URL state", () => {
  it("keeps a known sort column and drops an unknown one", () => {
    expect(validateAccountsSearch({ sort: "views" })).toEqual({ sort: "views" });
    expect(validateAccountsSearch({ sort: "bogus", x: "1" })).toEqual({});
    expect(validateAccountsSearch({ from: "2026-10-01", to: "2026-10-29", sort: "likes" })).toEqual(
      {
        from: "2026-10-01",
        to: "2026-10-29",
        sort: "likes",
      },
    );
  });

  it("keeps ?uploadedOnly=true with a lens and drops it without one", () => {
    const lens = { from: "2026-10-01", to: "2026-10-30" };
    expect(validateAccountsSearch({ ...lens, uploadedOnly: true })).toEqual({
      ...lens,
      uploadedOnly: true,
    });
    expect(validateAccountsSearch({ ...lens, uploadedOnly: "true", lifetime: false })).toEqual({
      ...lens,
      uploadedOnly: true,
    });
    expect(validateAccountsSearch({ ...lens, uploadedOnly: false })).toEqual(lens);
    expect(validateAccountsSearch({ uploadedOnly: true })).toEqual({});
  });

  it("replaces a search the route would not accept with its validated form", () => {
    const replace = vi.fn();
    const { result } = renderHook(() =>
      useCanonicalSearch({ sort: "bogus", platforms: "tiktok" }, validateAccountsSearch, replace),
    );
    expect(result.current).toEqual({ platforms: "tiktok" });
    expect(replace).toHaveBeenCalledWith({ platforms: "tiktok" });
  });

  it("leaves a valid search alone", () => {
    const replace = vi.fn();
    renderHook(() => useCanonicalSearch({ sort: "views" }, validateAccountsSearch, replace));
    expect(replace).not.toHaveBeenCalled();
  });
});
