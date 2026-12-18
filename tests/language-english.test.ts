import { describe, expect, it } from "vitest";
import { looksNonEnglish } from "@/lib/rag/language";

describe("looksNonEnglish", () => {
  it.each([
    "voli da Catania a Milano il 20 gennaio 2027, un adulto",
    "voli da Catania",
    "hôtel à Paris pour trois nuits",
    "Flüge nach Berlin",
    "perché il cielo è blu?",
    "vuelos baratos para Madrid",
  ])("flags %s", (text) => expect(looksNonEnglish(text)).toBe(true));

  it.each([
    "flight prices from Rome to London",
    "plot a sine wave",
    "what's 17% of 2340",
    "is the PIC18F47Q10 in stock?",
    "update my résumé for the job",
    "Catania Milano",
  ])("leaves %s alone", (text) => expect(looksNonEnglish(text)).toBe(false));
});
