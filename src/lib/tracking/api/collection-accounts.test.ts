import { describe, expect, it } from "vitest";
import { holds } from "./engine";

// A collection holds an account before the account has any videos,
// so the collection filter must read the account's own membership too.
describe("holds", () => {
  const a = { collectionIds: ["c1", "c2"] };
  it("matches any of the picked collections", () => {
    expect(holds(a, { collectionIds: ["c2", "c9"] })).toBe(true);
    expect(holds(a, { collectionIds: ["c9"] })).toBe(false);
  });
  it("needs every picked collection with matchAllCollections", () => {
    expect(holds(a, { collectionIds: ["c1", "c2"], matchAllCollections: true })).toBe(true);
    expect(holds(a, { collectionIds: ["c1", "c9"], matchAllCollections: true })).toBe(false);
  });
  it("is false without a filter or without membership", () => {
    expect(holds(a, {})).toBe(false);
    expect(holds({}, { collectionIds: ["c1"] })).toBe(false);
  });
});
