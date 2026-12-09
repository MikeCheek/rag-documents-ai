import { describe, expect, it } from "vitest";
import { chunkPages, chunkText } from "@/lib/rag/chunk";
import { overlapLength, rebuildSegments } from "@/lib/rag/document-text";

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
