import { describe, expect, it } from "vitest";
import { checkCollectionName, NAME_RULE } from "./collection-rules";
import { describeChange, diffMembers } from "@/components/tracking/collections/AddContentDialog";

const existing = [
  { id: "1", name: "Lima" },
  { id: "3", name: "Bravo" },
];

describe("collection names", () => {
  it("accepts letters, numbers, spaces, hyphens and underscores", () => {
    expect(checkCollectionName(" Street Interviews_2-b ", existing)).toEqual({
      ok: true,
      name: "Street Interviews_2-b",
    });
  });

  it("refuses other characters, sub-collections (unused by ACME) and a taken name", () => {
    expect(checkCollectionName("Bad!Name", existing)).toEqual({ ok: false, error: NAME_RULE });
    expect(checkCollectionName("Lima/Sub", existing)).toEqual({ ok: false, error: NAME_RULE });
    expect(checkCollectionName("lima", existing)).toEqual({
      ok: false,
      error: '"lima" already exists.',
    });
    // Renaming to its own name is not "taken".
    expect(checkCollectionName("Lima", existing, "1")).toEqual({ ok: true, name: "Lima" });
  });

  it("is not an error while empty", () => {
    expect(checkCollectionName("  ", existing)).toEqual({ ok: false, error: null });
  });
});

describe("Add content changes", () => {
  it("adds what is newly checked and removes what was unchecked", () => {
    const change = diffMembers(
      { accountIds: ["a1", "a2"], videoIds: ["v1"] },
      { accountIds: new Set(["a2", "a3"]), videoIds: new Set(["v1", "v2", "v3"]) },
    );
    expect(change).toEqual({
      addAccounts: ["a3"],
      removeAccounts: ["a1"],
      addVideos: ["v2", "v3"],
      removeVideos: [],
    });
    expect(describeChange(change)).toBe("Add 1 account · Add 2 videos · Remove 1 account");
    expect(
      describeChange({ addAccounts: [], removeAccounts: [], addVideos: [], removeVideos: [] }),
    ).toBe("Nothing to change yet");
  });
});
