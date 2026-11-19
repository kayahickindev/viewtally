// The 404 page is one component with one copy, inside the app and outside it;
// /tracking/creators opens All Creators; the component lab is development-only.
import { isNotFound, isRedirect } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
  useRouter: () => ({ history: { back: vi.fn() } }),
}));

import { NotFoundPage } from "@/components/NotFoundPage";
import { Route as RootRoute } from "@/routes/__root";
import { Route as TrackingSplat } from "@/routes/_app/tracking/$";
import { Route as CreatorsIndex } from "@/routes/_app/tracking/creators/index";
import { Route as LabRoute } from "@/routes/_app/tracking/lab";

describe("the 404 page", () => {
  it("is the same component and copy at the root and under /tracking", () => {
    expect(TrackingSplat.options.component).toBe(NotFoundPage);
    const RootNotFound = RootRoute.options.notFoundComponent as ComponentType;
    render(<RootNotFound />);
    expect(screen.getByRole("heading", { name: "No Page Here" })).toBeTruthy();
    expect(
      screen.getByText("This link may be old or mistyped. Go back, or head home to your Overview."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Go Back" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go Home" })).toHaveAttribute("href", "/tracking");
    expect(screen.queryByText("Page not found")).toBeNull();
  });
});

describe("/tracking/creators", () => {
  const beforeLoad = CreatorsIndex.options.beforeLoad as unknown as (ctx: {
    search: { week?: string };
  }) => unknown;
  const thrown = (search: { week?: string }) => {
    try {
      beforeLoad({ search });
    } catch (e) {
      return e as { options: { to: string; search: unknown } };
    }
    throw new Error("no redirect");
  };

  it("redirects to All Creators, keeping the week", () => {
    const r = thrown({ week: "2026-W44" });
    expect(isRedirect(r)).toBe(true);
    expect(r.options.to).toBe("/tracking/creators/all-creators");
    expect(r.options.search).toEqual({ week: "2026-W44" });
    expect(thrown({}).options.search).toEqual({});
  });
});

describe("the component lab", () => {
  const beforeLoad = LabRoute.options.beforeLoad as unknown as () => unknown;
  afterEach(() => vi.unstubAllEnvs());

  it("opens in a development build", () => {
    vi.stubEnv("DEV", true);
    expect(() => beforeLoad()).not.toThrow();
  });

  it("is a 404 in a production build", () => {
    vi.stubEnv("DEV", false);
    let thrown: unknown;
    try {
      beforeLoad();
    } catch (e) {
      thrown = e;
    }
    expect(isNotFound(thrown)).toBe(true);
  });
});
