import { describe, expect, it } from "vitest";

import { composeItemName } from "~/utils/item-form";

describe("composeItemName", () => {
  it("appends the edition for books", () => {
    expect(composeItemName(" The Hobbit ", " Illustrated ", "Book")).toBe(
      "The Hobbit (Illustrated)"
    );
  });

  it("ignores blank editions", () => {
    expect(composeItemName("The Hobbit", "  ", "Book")).toBe("The Hobbit");
    expect(composeItemName("The Hobbit", null, "Book")).toBe("The Hobbit");
  });

  it("ignores editions for non-book categories", () => {
    expect(composeItemName("Drill", "XL", "Tool")).toBe("Drill");
  });
});
