// The one must keeps the error text every copy produced.
import { describe, expect, it } from "vitest";
import { must } from "./supabase-result";

describe("must", () => {
  it("returns the data when there is no error", () => {
    expect(must({ data: [1], error: null }, "rows")).toEqual([1]);
    expect(must({ data: null, error: null }, "rows")).toBeNull();
  });

  it('throws "<what>: <message>"', () => {
    expect(() => must({ data: null, error: { message: "boom" } }, "insert video")).toThrow(
      new Error("insert video: boom"),
    );
  });
});
