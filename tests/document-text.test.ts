import { describe, expect, it } from "vitest";
import { chunkPages, chunkText } from "@/lib/rag/chunk";
import { overlapLength, passageRanges, rebuildSegments } from "@/lib/rag/document-text";

const sentence = (i: number) => `Sentence number ${i} talks about topic ${i % 7} in some detail here.`;
const body = Array.from({ length: 120 }, (_, i) => sentence(i)).join(" ");
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

describe("rebuildSegments", () => {
  it("rebuilds the original text from overlapping chunks, each sentence once", () => {
    const chunks = chunkText(body).map((content, chunkIndex) => ({ chunkIndex, content, pageStart: null, pageEnd: null }));
    expect(chunks.length).toBeGreaterThan(3);
    // The chunker really does overlap: chunk 1 starts with chunk 0's tail.
    expect(overlapLength(chunks[0].content, chunks[1].content)).toBeGreaterThan(0);

    const rebuilt = rebuildSegments(chunks).map((s) => s.text).join(" ");
    expect(flat(rebuilt)).toBe(flat(body));
  });

  it("orders by chunk index and keeps page ranges", () => {
    const pages = [body.slice(0, 3000), body.slice(3000)];
    const chunks = chunkPages(pages)
      .map((c, chunkIndex) => ({ chunkIndex, content: c.content, pageStart: c.pageStart, pageEnd: c.pageEnd }))
      .reverse();
    const segments = rebuildSegments(chunks);
    expect(segments.map((s) => s.chunkIndex)).toEqual([...segments.map((s) => s.chunkIndex)].sort((a, b) => a - b));
    expect(segments[0].pageStart).toBe(1);
    expect(segments.at(-1)!.pageEnd).toBe(2);
    expect(flat(segments.map((s) => s.text).join(" "))).toBe(flat(pages.join(" ")));
  });

  it("doesn't trim a chunk that only shares letters, not whole words", () => {
    expect(overlapLength("the end of art", "artistic license")).toBe(0);
    expect(overlapLength("one two. Three four.", "Three four. Five.")).toBe("Three four.".length);
  });
});

describe("passageRanges", () => {
  const chunks = [
    { chunkIndex: 0, content: "The sensor sits on the I2C bus. Its address is 0x76 by default.", pageStart: 1, pageEnd: 1 },
    { chunkIndex: 1, content: "Its address is 0x76 by default. Pull SDO high for 0x77 instead.", pageStart: 1, pageEnd: 1 },
    { chunkIndex: 2, content: "Power it from 3.3 V only.", pageStart: 2, pageEnd: 2 },
  ];
  const segments = rebuildSegments(chunks);

  it("highlights the passage's own text and the sentences it repeats from the one before", () => {
    const ranges = passageRanges(segments, 1, chunks[1].content);
    expect(ranges).toHaveLength(2);
    const [tail, own] = ranges;
    expect(segments[0].text.slice(tail.start, tail.end)).toBe("Its address is 0x76 by default.");
    expect(own).toEqual({ chunkIndex: 1, start: 0, end: segments[1].text.length });
  });

  it("highlights only the segment when nothing was carried over", () => {
    expect(passageRanges(segments, 2, chunks[2].content)).toEqual([{ chunkIndex: 2, start: 0, end: segments[2].text.length }]);
    expect(passageRanges(segments, 0, chunks[0].content)).toEqual([{ chunkIndex: 0, start: 0, end: segments[0].text.length }]);
  });

  it("finds the start despite rejoined hyphens and other spacing", () => {
    const segs = [
      { chunkIndex: 0, text: "Intro text here. The measure-ment  range   is wide enough for most rooms." },
      { chunkIndex: 1, text: "Calibrate it once a year." },
    ];
    const [tail] = passageRanges(segs, 1, "The measurement range is wide enough for most rooms. Calibrate it once a year.");
    expect(segs[0].text.slice(tail.start, tail.end)).toBe("The measure-ment  range   is wide enough for most rooms.");
  });

  it("returns nothing when the segment isn't there", () => {
    expect(passageRanges(segments, 9, "anything at all here")).toEqual([]);
  });
});
