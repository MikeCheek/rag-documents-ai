import { describe, expect, it } from "vitest";
import { passagePieces, passageSpans } from "@/lib/pdf-highlight";

const pieces = ["2.3 Power", "The sensor draws 3.1 µA in sleep", "mode and 12 mA while measur-", "ing. Use a 3.3 V supply.", "Page 4"];

describe("passagePieces", () => {
  it("finds a passage despite spacing and hyphenation", () => {
    expect(passagePieces(pieces, "The sensor draws 3.1 µA in sleep mode and 12 mA while measuring.")).toEqual([1, 2, 3]);
  });

  it("falls back to the first and last words when the middle differs", () => {
    const passage = "The sensor draws 3.1 µA in sleep mode | and 12 mA | while measuring. Use a 3.3 V supply, always.";
    expect(passagePieces(pieces, passage)).toEqual([1, 2, 3]);
  });

  it("covers what's on the page when the passage continues on the next one", () => {
    expect(passagePieces(pieces, "Use a 3.3 V supply. Then connect the I2C lines to the host and pull them up.")).toEqual([3]);
    // And one that began on the page before.
    expect(passagePieces(pieces, "Read the datasheet section on voltage first. 2.3 Power The sensor draws")).toEqual([0, 1]);
  });

  it("returns nothing for a passage that isn't there", () => {
    expect(passagePieces(pieces, "Completely unrelated text about cooking pasta al dente.")).toEqual([]);
  });
});

describe("passageSpans", () => {
  it("marks only the passage's part of the lines it starts and ends in", () => {
    const spans = passageSpans(pieces, "Use a 3.3 V supply.");
    expect(spans).toEqual([{ piece: 3, start: 5, end: 23 }]);
    expect(pieces[3].slice(5, 23)).toBe("Use a 3.3 V supply");
  });
});
