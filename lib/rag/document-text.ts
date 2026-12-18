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

const SPLIT = /(\p{L}*\p{Ll})-\s+(?!(?:and|or|nor|to|e|o|ed|und|oder|et|ou|y)\b)(\p{Ll}\p{L}*)/gu;

/**
 * The words a text uses on their own, leaving out the halves of words
 * split by a line-break hyphen. joinHyphenated decides with it.
 */
export function hyphenVocabulary(text: string): Set<string> {
  const words = new Set<string>();
  for (const m of text.replace(SPLIT, " ").matchAll(/\p{L}+/gu)) words.add(m[0].toLowerCase());
  return words;
}

/**
 * Rejoins words the PDF hyphenated across a line: "sam- pling" becomes
 * "sampling". A compound that happened to break at its hyphen keeps it,
 * without the space: when both halves are words the text uses on their own
 * and the joined form isn't, "zero- value" becomes "zero-value". Not before
 * "and", "or" and the like ("first- and second-order"). Pass the whole
 * document's vocabulary when the text is one part of it.
 */
export function joinHyphenated(text: string, vocabulary: Set<string> = hyphenVocabulary(text)): string {
  return text.replace(SPLIT, (_, left: string, right: string) => {
    const joined = `${left}${right}`.toLowerCase();
    if (vocabulary.has(joined)) return left + right;
    // Two-letter first halves are syllables ("al- most", "co- operate"),
    // even when the text has them as words ("et al."); one letter is a
    // compound ("y-axis").
    const compound = left.length !== 2 && vocabulary.has(left.toLowerCase()) && vocabulary.has(right.toLowerCase());
    return compound ? `${left}-${right}` : left + right;
  });
}

// Hyphens dropped altogether, so a probe quoted with the PDF's "sam- pling"
// matches the reader's "sampling", and "zero- value" its "zero-value".
const normalize = (s: string) => s.replace(/-\s*/g, "").replace(/\s+/g, " ").trim().toLowerCase();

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
      // The words can run across a boundary (a passage's middle may be the
      // sentences it shares with the one before): when the cited passage
      // number is one of the segments they touch, that one is meant.
      for (let j = i; j < segments.length && starts[j] < at + probe.length; j++) {
        if (segments[j].chunkIndex === chunkIndex) return chunkIndex;
      }
      return segments[i].chunkIndex;
    }
  }
  if (chunkIndex === null) return null;
  return [...segments].reverse().find((s) => s.chunkIndex <= chunkIndex)?.chunkIndex ?? null;
}

/** A highlighted stretch of one segment's text: [start, end) character offsets. */
export type PassageRange = { chunkIndex: number; start: number; end: number };

/**
 * Where a cited passage sits in the rebuilt text, for highlighting it.
 * A stored passage begins with the sentences it repeats from the one
 * before, which the reader shows at the end of the previous segment: that
 * tail is part of the passage too. `focus` is the segment findFocusSegment
 * chose. The match tolerates the reader's display changes (rejoined
 * hyphenated words, spacing); when the passage's start can't be found,
 * the whole focus segment is highlighted.
 */
export function passageRanges(
  segments: Pick<TextSegment, "chunkIndex" | "text">[],
  focus: number | null,
  passage: string
): PassageRange[] {
  const at = segments.findIndex((s) => s.chunkIndex === focus);
  if (at < 0) return [];
  const ranges: PassageRange[] = [{ chunkIndex: segments[at].chunkIndex, start: 0, end: segments[at].text.length }];
  const prev = segments[at - 1];
  const whole = normalize(passage);
  if (!prev || whole.length < 12) return ranges;
  // The longest end of the previous segment that the passage starts with,
  // from a word start, found on a normalized copy that keeps a map back to
  // the displayed text's offsets.
  const { text: flat, offsets } = normalizeWithOffsets(prev.text);
  for (let i = Math.max(0, flat.length - MAX_OVERLAP_CHARS); i < flat.length; i++) {
    if (i > 0 && flat[i - 1] !== " ") continue;
    const tail = flat.slice(i);
    if (tail.length < 12) break;
    if (whole.startsWith(tail)) {
      ranges.unshift({ chunkIndex: prev.chunkIndex, start: offsets[i], end: prev.text.length });
      break;
    }
  }
  return ranges;
}

/** normalize(), plus each output character's offset in the input. */
function normalizeWithOffsets(input: string): { text: string; offsets: number[] } {
  let text = "";
  const offsets: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === "-") {
      // "-" followed by spaces is dropped, as in normalize().
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j++;
      i = j - 1;
      continue;
    }
    if (/\s/.test(c)) {
      pendingSpace = text.length > 0;
      continue;
    }
    if (pendingSpace) {
      text += " ";
      offsets.push(i);
      pendingSpace = false;
    }
    text += c.toLowerCase();
    offsets.push(i);
  }
  return { text, offsets };
}
