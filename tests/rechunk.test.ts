import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: () => ({}), chunksTable: {}, documentFilesTable: {} }));

import { chunkPages, chunkText } from "@/lib/rag/chunk";
import { findFocusSegment, rebuildSegments } from "@/lib/rag/document-text";
import { carryUsage, fileTextUsable, textFromSegments } from "@/lib/rag/rechunk";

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

describe("findFocusSegment", () => {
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
