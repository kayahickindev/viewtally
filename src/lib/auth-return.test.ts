import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rememberReturnPath, safeReturnPath, takeReturnPath } from "./auth-return";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      getSession: async () => ({ data: { session: null } }),
      signOut: vi.fn(async () => ({ error: null })),
    },
  },
}));

import { AuthProvider, useAuth } from "./auth";

describe("auth return path", () => {
  beforeEach(() => localStorage.clear());

  it("accepts app paths with their query", () => {
    expect(safeReturnPath("/tracking/videos?sort=views")).toBe("/tracking/videos?sort=views");
  });

  it("refuses other origins, protocol-relative and /auth itself", () => {
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/\\evil",
      "/auth",
      "/auth?x=1",
      42,
      null,
    ])
      expect(safeReturnPath(bad)).toBeNull();
  });

  it("refuses control and whitespace characters a browser would drop", () => {
    for (const bad of ["/\t/evil.example", "/\n/evil.example", "/ /evil.example", "/x\u007f"])
      expect(safeReturnPath(bad)).toBeNull();
  });

  it("refuses /auth in any case", () => {
    for (const bad of ["/AUTH", "/Auth?redirect=/x", "/aUtH/"])
      expect(safeReturnPath(bad)).toBeNull();
  });

  it("survives the magic-link round trip once", () => {
    rememberReturnPath("/tracking/accounts");
    expect(takeReturnPath(undefined)).toBe("/tracking/accounts");
    expect(takeReturnPath(undefined)).toBeNull();
  });

  it("prefers the explicit param", () => {
    rememberReturnPath("/tracking/accounts");
    expect(takeReturnPath("/tracking/videos")).toBe("/tracking/videos");
  });

  it("an invalid value clears an older stored path", () => {
    rememberReturnPath("/tracking/accounts");
    rememberReturnPath("/\t/evil.example");
    expect(takeReturnPath(undefined)).toBeNull();
  });

  it("signOut clears the stored path for the next person", async () => {
    rememberReturnPath("/tracking/accounts");
    let auth: ReturnType<typeof useAuth> | null = null;
    const Probe = () => {
      auth = useAuth();
      return null;
    };
    render(createElement(AuthProvider, null, createElement(Probe)));
    await act(async () => {
      await auth!.signOut();
    });
    expect(localStorage.getItem("vt.auth-return")).toBeNull();
    expect(takeReturnPath(undefined)).toBeNull();
  });
});
