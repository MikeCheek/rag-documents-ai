// Rebuilds a document's readable text from its stored chunks, for the
// Shelf's reader. Every document has chunks, including those uploaded
// before original files were kept, so this always works.
//
// The chunker (lib/rag/chunk.ts) starts each chunk with the last sentence
// or two of the previous one, so a fact on a boundary stays findable from
// either side. Joined naively, those sentences would appear twice; here
// each chunk drops the prefix it repeats from the one before.

export type ChunkRow = {
  chunkIndex: number;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
};

export type TextSegment = {
  /** The chunk this text comes from, so a cited passage can be found. */
  chunkIndex: number;
  /** The text this chunk adds after the previous one (overlap removed). */
  text: string;
  pageStart: number | null;
  pageEnd: number | null;
};

// The overlap is at most ~30 words; this bounds the search generously.
const MAX_OVERLAP_CHARS = 2_000;

/**
 * Length of the longest prefix of `next` that is also a suffix of `prev`
 * starting at a word boundary — the sentences the chunker carried over.
 * Only an overlap that ends at a word boundary in `next` counts, so a chunk
 * that merely starts with the same letters isn't trimmed mid-word.
 */
export function overlapLength(prev: string, next: string): number {
  const from = Math.max(0, prev.length - MAX_OVERLAP_CHARS);
  for (let i = from; i < prev.length; i++) {
    if (i > 0 && prev[i - 1] !== " ") continue;
    const suffix = prev.slice(i);
    if (suffix.length > next.length) continue;
    if (!next.startsWith(suffix)) continue;
    if (suffix.length < next.length && next[suffix.length] !== " ") continue;
    return suffix.length;
  }
  return 0;
}

export function rebuildSegments(chunks: ChunkRow[]): TextSegment[] {
  const ordered = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const segments: TextSegment[] = [];
  let prev: string | null = null;
  for (const chunk of ordered) {
    const cut = prev === null ? 0 : overlapLength(prev, chunk.content);
    const text = chunk.content.slice(cut).trim();
    prev = chunk.content;
    if (!text) continue;
    segments.push({ chunkIndex: chunk.chunkIndex, text, pageStart: chunk.pageStart, pageEnd: chunk.pageEnd });
  }
  return segments;
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The segment a citation link points at. Words from the passage (`near`)
 * win when they're found, even across a segment boundary: passage numbers
 * change when a document is split again. Otherwise the passage number, or
 * the nearest earlier segment for a passage that only repeated the one
 * before it.
 */
export function findFocusSegment(
  segments: Pick<TextSegment, "chunkIndex" | "text">[],
  chunkIndex: number | null,
  near: string | null
): number | null {
  const probe = near ? normalize(near) : "";
  if (probe.length >= 10) {
    let joined = "";
    const starts: number[] = [];
    for (const s of segments) {
      if (joined) joined += " ";
      starts.push(joined.length);
      joined += normalize(s.text);
    }
    const at = joined.indexOf(probe);
    if (at >= 0) {
      let i = starts.length - 1;
      while (i > 0 && starts[i] > at) i--;
      return segments[i].chunkIndex;
    }
  }
  if (chunkIndex === null) return null;
  return [...segments].reverse().find((s) => s.chunkIndex <= chunkIndex)?.chunkIndex ?? null;
}
