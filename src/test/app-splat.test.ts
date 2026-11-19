// Any app path no route claims is a 404, never a redirect.
import { isNotFound } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { Route } from "@/routes/_app/$";

type BeforeLoad = (ctx: { location: { pathname: string } }) => unknown;
const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad;

function thrown(pathname: string): unknown {
  try {
    beforeLoad({ location: { pathname } });
  } catch (e) {
    return e;
  }
  throw new Error(`${pathname} did not throw`);
}

describe("unknown app paths", () => {
  it.each(["/nope", "/settings", "/overview/", "/a/b/c"])("%s is a 404", (p) => {
    expect(isNotFound(thrown(p))).toBe(true);
  });
});
