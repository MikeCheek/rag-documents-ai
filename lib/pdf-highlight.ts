// Finds a cited passage among a PDF page's text pieces, for highlighting
// it on the rendered page (components/PdfPassageView.tsx). The passage
// was extracted from the same pieces (lib/rag/extract-text.ts), but with
// spacing, hyphenation and table layout changed, so both sides are
// compared on letters and digits only.

const KEEP = /[\p{L}\p{N}]/u;

/** Letters and digits of a text, lowercased, with where each came from. */
function flatten(pieces: string[]): { text: string; owner: number[]; offset: number[] } {
  let text = "";
  const owner: number[] = [];
  const offset: number[] = [];
  pieces.forEach((piece, i) => {
    const chars = [...piece];
    chars.forEach((ch, at) => {
      if (!KEEP.test(ch.toLowerCase())) return;
      text += ch.toLowerCase();
      owner.push(i);
      offset.push(at);
    });
  });
  return { text, owner, offset };
}

/** A piece the passage covers, from character `start` to `end` (exclusive) of it. */
export type PieceSpan = { piece: number; start: number; end: number };

function letters(text: string): string {
  return [...text.toLowerCase()].filter((ch) => KEEP.test(ch)).join("");
}

/**
 * The indexes of the pieces the passage covers, in order, or [] when it
 * can't be found. Exact matches win; otherwise the passage's first and
 * last words anchor the range, which survives small differences in the
 * middle (a table read differently, a repeated header).
 */
export function passagePieces(pieces: string[], passage: string): number[] {
  return passageSpans(pieces, passage).map((s) => s.piece);
}

/**
 * Like passagePieces, with the part of the first and last piece the
 * passage covers, so a line it starts or ends in is only partly marked.
 */
export function passageSpans(pieces: string[], passage: string): PieceSpan[] {
  const { text, owner, offset } = flatten(pieces);
  const wanted = letters(passage);
  if (wanted.length < 8 || !text) return [];
  const range = (from: number, to: number): PieceSpan[] => {
    to = Math.min(to, owner.length - 1);
    const first = owner[from];
    const last = owner[to];
    return Array.from({ length: last - first + 1 }, (_, k) => {
      const piece = first + k;
      const length = [...pieces[piece]].length;
      return {
        piece,
        start: piece === first ? offset[from] : 0,
        end: piece === last ? offset[to] + 1 : length,
      };
    });
  };
  const exact = text.indexOf(wanted);
  if (exact >= 0) return range(exact, exact + wanted.length - 1);

  // The longest start of the passage on these pages (it may begin on an
  // earlier page), then as far as the letters keep matching.
  let head = -1;
  for (let len = Math.min(60, wanted.length); len >= 12 && head < 0; len--) head = text.indexOf(wanted.slice(0, len));
  // The longest end of it (it may end on a later page).
  let tailEnd = -1;
  for (let len = Math.min(60, wanted.length); len >= 12 && tailEnd < 0; len--) {
    const at = text.indexOf(wanted.slice(-len), head >= 0 ? head : 0);
    if (at >= 0) tailEnd = at + len - 1;
  }
  if (head >= 0 && tailEnd >= 0 && tailEnd - head < wanted.length * 1.5) return range(head, tailEnd);
  if (head >= 0) {
    let k = 0;
    while (head + k < text.length && k < wanted.length && text[head + k] === wanted[k]) k++;
    return range(head, head + k - 1);
  }
  if (tailEnd >= 0) {
    let k = 0;
    while (tailEnd - k >= 0 && k < wanted.length && text[tailEnd - k] === wanted[wanted.length - 1 - k]) k++;
    return range(tailEnd - k + 1, tailEnd);
  }
  return [];
}
