/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { cn } from "./utils";

describe("cn", () => {
  it("merges conflicting Tailwind utilities with the last class winning", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
  });

  it("filters falsy class values", () => {
    // eslint-disable-next-line no-constant-binary-expression
    expect(cn("foo", false && "bar", "baz")).toBe("foo baz");
  });
});
