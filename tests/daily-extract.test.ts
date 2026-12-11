import { describe, expect, it } from "vitest";
import {
  isGoodPassage,
  readability,
  localClock,
  needsWork,
  parseExtractReply,
  trimToSentences,
  validTimeZone,
} from "@/lib/daily/extract";

const prose =
  "Photosynthesis converts light energy into chemical energy stored in sugars. It takes place in the chloroplasts of plant cells, " +
  "where chlorophyll absorbs mostly red and blue light. The light reactions split water and release oxygen as a by-product. " +
  "The energy captured is then used in the Calvin cycle to fix carbon dioxide into organic molecules. " +
  "Because nearly every food chain starts with this process, it sustains almost all life on the planet. " +
  "Changes in light, temperature or water supply therefore ripple through entire ecosystems.";

describe("localClock", () => {
  const now = new Date("2026-12-10T23:30:00Z");
  it("gives the day and hour in the user's zone, not the server's", () => {
    expect(localClock("Europe/Rome", now)).toEqual({ day: "2026-12-11", hour: 0 });
    expect(localClock("America/New_York", now)).toEqual({ day: "2026-12-10", hour: 18 });
    expect(localClock("UTC", now)).toEqual({ day: "2026-12-10", hour: 23 });
  });
  it("accepts only real zone names", () => {
    expect(validTimeZone("Europe/Rome")).toBe("Europe/Rome");
    expect(validTimeZone("Mars/Olympus")).toBeNull();
    expect(validTimeZone(42)).toBeNull();
  });
});

describe("isGoodPassage", () => {
  it("accepts ordinary prose", () => {
    expect(isGoodPassage(prose, null)).toBe(true);
  });
  it("skips reference lists, by section or by citations", () => {
    expect(isGoodPassage(prose, "References")).toBe(false);
    expect(isGoodPassage(prose, "Bibliografia")).toBe(false);
    const refs = `${prose} [1] Smith et al. 2020. [2] Rossi et al. 2021. doi 10.1000/x https://example.org [3]`;
    expect(isGoodPassage(refs, null)).toBe(false);
  });
  it("skips tables, number-heavy text and tables of contents", () => {
    const table = `${prose}\n| Model | Score |\n| A | 0.91 |\n| B | 0.87 |`;
    expect(isGoodPassage(table, null)).toBe(false);
    const numbers = `${prose} ${"12.5 37.1 44.0 91.3 ".repeat(20)}`;
    expect(isGoodPassage(numbers, null)).toBe(false);
    const toc = Array.from({ length: 30 }, (_, i) => `Chapter ${i} Overview`).join("\n") + `\n${prose}`;
    expect(isGoodPassage(toc, null)).toBe(false);
  });
  it("skips formulas, run-together glossaries and contact details", () => {
    expect(isGoodPassage(`${prose} We get p = q + r, then s = t × u, so v ≤ w and x ∈ y with z ≈ 1 (B.31).`, null)).toBe(false);
    const glossary = "catalystA substance that speeds up a reaction. cationAn ion with a positive charge. centrifugationThe process of spinning. " + prose;
    expect(isGoodPassage(glossary, null)).toBe(false);
    expect(isGoodPassage(`${prose} Contact: a@lab.org, b@lab.org, c@lab.org, d@lab.org.`, null)).toBe(false);
  });
  it("skips short passages and text without sentences", () => {
    expect(isGoodPassage(prose.slice(0, 300), null)).toBe(false);
    expect(isGoodPassage(prose.replace(/\./g, ","), null)).toBe(false);
  });
});

describe("readability", () => {
  it("ranks plain prose above text full of glued words, numbers and pointers to tables", () => {
    const messy =
      "For our running example, there are five connections:bttn2is connected todoor1,bttn3 is connected todoor1, door2. " +
      "See Table 2 and Figure 3 for the settings (k = 16) (lr 0.001) (batch 64) (seed 1) (steps 1000) (warmup 100). " +
      "We used 512 units in 2 layers as in Appendix B.";
    expect(readability(prose)).toBeGreaterThan(readability(messy) + 0.5);
  });
});

describe("trimToSentences", () => {
  it("drops a broken first and last sentence", () => {
    const cut = "of the leaf surface. " + prose + " The Calvin cycle then";
    expect(trimToSentences(cut)).toBe(prose);
  });
  it("leaves a passage that already starts and ends cleanly", () => {
    expect(trimToSentences(prose)).toBe(prose);
  });
  it("rejoins words hyphenated across lines", () => {
    expect(trimToSentences("We improve noise sam- pling for rectified flow mod- els. It works well.")).toBe(
      "We improve noise sampling for rectified flow models. It works well."
    );
  });
  it("joins lines broken inside a paragraph and keeps paragraph breaks", () => {
    expect(trimToSentences("First line\ncontinues here. Second one.\n\nNew paragraph.")).toBe(
      "First line continues here. Second one.\n\nNew paragraph."
    );
  });
  it("keeps the text when the only boundary is far from the edge", () => {
    const long = "and so " + prose.replace(/\. /g, ", ") ;
    expect(trimToSentences(long).startsWith("and so")).toBe(true);
  });
});

describe("parseExtractReply", () => {
  it("reads the three parts", () => {
    const reply = "TITLE: How plants store sunlight\nEXPLANATION: Plants turn light into sugar.\nIt feeds nearly all life.\nQUESTION: What happens to a food chain in a long drought?";
    expect(parseExtractReply(reply)).toEqual({
      title: "How plants store sunlight",
      explanation: "Plants turn light into sugar. It feeds nearly all life.",
      question: "What happens to a food chain in a long drought?",
      recallQuestion: null,
      recallAnswer: null,
    });
  });
  it("tolerates thinking, bold labels and headings", () => {
    const reply = "<think>Let me see.</think>\n**TITLE:** Luce e zuccheri\n## EXPLANATION: Le piante trasformano la luce in zuccheri.\n**QUESTION:** Perché conta?";
    expect(parseExtractReply(reply)).toMatchObject({ title: "Luce e zuccheri", question: "Perché conta?" });
  });
  it("falls back to the first sentence for a missing title, and fails without an explanation", () => {
    expect(parseExtractReply("EXPLANATION: Plants make sugar. They need light.")?.title).toBe("Plants make sugar");
    expect(parseExtractReply("TITLE: Something")).toBeNull();
  });
});

describe("needsWork", () => {
  const now = new Date("2026-12-10T08:00:00Z");
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  it("writes a missing extract and leaves a ready one", () => {
    expect(needsWork(undefined, now)).toBe(true);
    expect(needsWork({ status: "ready", attempts: 1, attemptedAt: ago(5) }, now)).toBe(false);
  });
  it("retries a failure after half an hour, up to five attempts", () => {
    expect(needsWork({ status: "failed", attempts: 1, attemptedAt: ago(10) }, now)).toBe(false);
    expect(needsWork({ status: "failed", attempts: 1, attemptedAt: ago(31) }, now)).toBe(true);
    expect(needsWork({ status: "failed", attempts: 5, attemptedAt: ago(300) }, now)).toBe(false);
  });
  it("takes over a pending row left by a restart", () => {
    expect(needsWork({ status: "pending", attempts: 1, attemptedAt: ago(3) }, now)).toBe(false);
    expect(needsWork({ status: "pending", attempts: 1, attemptedAt: ago(11) }, now)).toBe(true);
  });
});
