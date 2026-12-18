import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: () => ({}), chunksTable: {}, documentFilesTable: {} }));

import { chunkPages, chunkText } from "@/lib/rag/chunk";
import { findFocusSegment, joinHyphenated, rebuildSegments } from "@/lib/rag/document-text";
import { carryUsage, fileTextUsable, prepareForIndexing, textFromSegments } from "@/lib/rag/rechunk";

const sentence = (i: number) => `Sentence number ${i} talks about topic ${i % 7} in some detail here.`;
const body = Array.from({ length: 300 }, (_, i) => sentence(i)).join(" ");
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const rows = (contents: string[], pages?: number[]) =>
  contents.map((content, chunkIndex) => ({
    chunkIndex,
    content,
    pageStart: pages ? pages[chunkIndex] : null,
    pageEnd: pages ? pages[chunkIndex] : null,
  }));

describe("re-splitting from stored passages", () => {
  it("keeps every sentence once when 350-word passages become 180-word ones", () => {
    const old = chunkText(body, { chunkSize: 350, overlap: 60 });
    const { pages, text } = textFromSegments(rebuildSegments(rows(old)));
    expect(pages).toBeNull();
    expect(flat(text)).toBe(flat(body));

    const fresh = chunkText(text);
    expect(fresh.length).toBeGreaterThan(old.length);
    expect(flat(rebuildSegments(rows(fresh)).map((s) => s.text).join(" "))).toBe(flat(body));
  });

  it("keeps the pages of a PDF, with empty pages in place", () => {
    const pageTexts = [body.slice(0, 4000), "", body.slice(4000, 9000)];
    const old = chunkPages(pageTexts, { chunkSize: 350, overlap: 60 });
    const { pages } = textFromSegments(
      rebuildSegments(old.map((c, i) => ({ chunkIndex: i, content: c.content, pageStart: c.pageStart, pageEnd: c.pageEnd })))
    );
    expect(pages).toHaveLength(3);
    expect(pages![1]).toBe("");
    expect(flat(pages!.join(" "))).toBe(flat(pageTexts.join(" ")));
  });
});

describe("fileTextUsable", () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
  it("uses the file when it reads back fully", () => {
    expect(fileTextUsable({ pages: null, text: words(1000) }, 1000)).toBe(true);
  });
  it("falls back when the file gives clearly less text", () => {
    expect(fileTextUsable({ pages: null, text: words(500) }, 1000)).toBe(false);
  });
  it("falls back when pages needed OCR (reading again gives them empty)", () => {
    expect(fileTextUsable({ pages: [words(600), "", words(600)], text: words(1200) }, 1000)).toBe(false);
  });
});

describe("carryUsage", () => {
  it("gives each new passage the count of the old passages it contains", () => {
    const old = [
      { content: "Alpha beta gamma delta epsilon zeta eta theta iota kappa.", usageCount: 5 },
      { content: "Lambda mu nu xi omicron pi rho sigma tau upsilon phi.", usageCount: 0 },
      { content: "Chi psi omega and a few more words to make it long enough.", usageCount: 2 },
    ];
    const fresh = [
      "Alpha beta gamma delta epsilon zeta eta theta iota kappa. Lambda mu nu xi omicron pi rho sigma tau upsilon phi.",
      "Chi psi omega and a few more words to make it long enough.",
      "Unrelated text.",
    ];
    expect(carryUsage(old, fresh)).toEqual([5, 2, 0]);
  });
});

describe("joinHyphenated", () => {
  it("rejoins words a PDF split across lines", () => {
    expect(joinHyphenated("we improve noise sam- pling for flow mod- els by invert- ing them")).toBe(
      "we improve noise sampling for flow models by inverting them"
    );
  });
  it("keeps the hyphen of a compound that broke at it, judged by the text's own words", () => {
    const text = "A zero value here, a value there. Values are zero- value at first. Later: cost, lowest, lowest- cost.";
    expect(joinHyphenated(text)).toBe("A zero value here, a value there. Values are zero-value at first. Later: cost, lowest, lowest-cost.");
    expect(joinHyphenated("Smith et al. say most of it is al- most done, on the y- axis, y and axis.")).toBe(
      "Smith et al. say most of it is almost done, on the y-axis, y and axis."
    );
    // The joined form used elsewhere wins
    expect(joinHyphenated("Use downsampling first. Then down- sampling again, down and sampling.")).toContain("Then downsampling again");
  });
  it("keeps real hyphens", () => {
    for (const text of ["first- and second-order terms", "pre- or post-training", "GAN- Based models", "state-of-the-art", "x - y"])
      expect(joinHyphenated(text)).toBe(text);
  });
});

describe("findFocusSegment", () => {
  it("finds a passage quoted with the PDF's hyphens in text shown without them", () => {
    const shown = [
      { chunkIndex: 0, text: "Intro text here." },
      { chunkIndex: 1, text: "We improve existing noise sampling techniques for training." },
    ];
    expect(findFocusSegment(shown, null, "improve existing noise sam- pling techniques")).toBe(1);
    const compound = [{ chunkIndex: 4, text: "Weights start zero-value and grow." }];
    expect(findFocusSegment(compound, null, "weights start zero- value and")).toBe(4);
  });

  const segments = [
    { chunkIndex: 0, text: "The first part talks about rivers and lakes." },
    { chunkIndex: 2, text: "The second part covers mountains and the climate there." },
    { chunkIndex: 3, text: "The third part is about deserts." },
  ];
  it("finds a passage by its words, whatever its number", () => {
    expect(findFocusSegment(segments, 0, "covers mountains and the")).toBe(2);
  });
  it("finds words that cross into the next segment", () => {
    expect(findFocusSegment(segments, null, "climate there. The third")).toBe(2);
  });
  it("falls back to the number when the words aren't there", () => {
    expect(findFocusSegment(segments, 3, "words that were never in it")).toBe(3);
    expect(findFocusSegment(segments, 1, null)).toBe(0);
  });
});

describe("prepareForIndexing", () => {
  it("rejoins line-break hyphens page by page, judged on the whole document", () => {
    const pages = [
      "Diffusion models learn by sam- pling noise. Pre- training helps.",
      "Better sampling and pre and training stay distinct words. Fast- er runs.",
    ];
    const out = prepareForIndexing({ pages, text: pages.join("\n\n") });
    expect(out.pages![0]).toBe("Diffusion models learn by sampling noise. Pre-training helps.");
    expect(out.pages![1]).toContain("Faster runs.");
    expect(out.text).toBe(out.pages!.join("\n\n"));
  });

  it("keeps real hyphens and leaves unpaged text as one", () => {
    const out = prepareForIndexing({ pages: null, text: "Use first- and second-order terms." });
    expect(out).toEqual({ pages: null, text: "Use first- and second-order terms." });
  });
});

describe("carryUsage after rejoining", () => {
  it("still matches a passage whose words were hyphenated", () => {
    const old = [{ content: "The sam- pling schedule controls how noise is removed at each step of the process.", usageCount: 4 }];
    expect(carryUsage(old, ["Intro. The sampling schedule controls how noise is removed at each step of the process."])).toEqual([4]);
  });
});

describe("findFocusSegment across a boundary", () => {
  it("prefers the cited passage when its words start in the segment before", () => {
    const segs = [
      { chunkIndex: 0, text: "The sensor sits on the I2C bus. Its address is 0x76 by default." },
      { chunkIndex: 1, text: "Pull SDO high for 0x77 instead." },
    ];
    expect(findFocusSegment(segs, 1, "0x76 by default. Pull SDO high")).toBe(1);
    // A stale number (the document was split again) still follows the words.
    expect(findFocusSegment(segs, 7, "0x76 by default. Pull SDO high")).toBe(0);
  });
});
