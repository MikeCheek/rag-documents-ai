// Splits text into overlapping chunks along paragraph and sentence
// boundaries, so a chunk never starts or ends mid-sentence unless a single
// sentence is longer than a whole chunk.
//
// Sizes are in words and chosen for the embedding model: all-MiniLM-L6-v2
// truncates its input at 256 tokens (~190 English words), so anything past
// that point in a chunk is invisible to vector search. 180 words keeps the
// whole chunk inside the window. The overlap carries the last sentence(s)
// of each chunk into the next, so a fact straddling a boundary stays
// retrievable from either side.

export const DEFAULT_CHUNK_WORDS = 180;
export const DEFAULT_OVERLAP_WORDS = 30;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Paragraphs first (blank lines), then sentences within each paragraph. */
export function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    const flat = paragraph.replace(/\s+/g, " ").trim();
    if (!flat) continue;
    // A sentence ends at . ! or ? (optionally followed by closing quotes or
    // brackets) and whitespace. Abbreviations occasionally split early,
    // which only costs a slightly earlier chunk boundary.
    const parts = flat.split(/(?<=[.!?]["')\]]*)\s+/);
    for (const part of parts) if (part.trim()) sentences.push(part.trim());
  }
  return sentences;
}

/** Hard-splits a sentence that alone exceeds the chunk size. */
function splitLongSentence(sentence: string, chunkSize: number): string[] {
  const words = sentence.split(/\s+/).filter(Boolean);
  const pieces: string[] = [];
  for (let i = 0; i < words.length; i += chunkSize) {
    pieces.push(words.slice(i, i + chunkSize).join(" "));
  }
  return pieces;
}

export type ChunkOptions = { chunkSize?: number; overlap?: number };

export type PagedChunk = {
  content: string;
  /**
   * The section heading the chunk falls under ("3.2 Results"), when the
   * text had recognizable headings; null otherwise.
   */
  section?: string | null;
  /** 1-based page range the chunk's text came from; null without pages. */
  pageStart: number | null;
  pageEnd: number | null;
};

type Unit = { text: string; words: number; page: number | null; section: string | null; table?: boolean };

/** A table row as PDF extraction writes it: "| a | b | c |" (lib/rag/pdf-tables.ts). */
function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.length > 2 && t.startsWith("| ") && t.endsWith(" |");
}

const SECTION_WORDS =
  /^(abstract|introduction|background|related work|preliminaries|methods?|methodology|materials and methods|approach|experiments?|evaluation|results?|discussion|conclusions?|future work|limitations|summary|references|bibliography|acknowledge?ments?|appendix(?: [a-z0-9]+)?|sommario|introduzione|metodi|risultati|discussione|conclusioni|bibliografia)$/i;

/**
 * Whether a line of extracted text is a section heading: a numbered
 * heading ("2.1 Training setup", "IV. RESULTS"), a Markdown heading, a
 * standard section name on its own line ("Abstract", "Conclusions"), or a
 * short all-caps line.
 * Numbered list items and sentences end with punctuation and don't count.
 */
export function headingOf(line: string): string | null {
  if (isTableRow(line)) return null;
  const markdown = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
  if (markdown) return markdown[1].trim().slice(0, 90) || null;
  const text = line.replace(/\s+/g, " ").trim();
  if (text.length < 3 || text.length > 90) return null;
  if (/[.,;:]$/.test(text)) return null;
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (letters < 3 || letters / text.length < 0.5) return null;
  const words = text.split(" ");
  // Short, so a wrapped line that happens to start with a number ("2 Students
  // in each group were") is rarely taken for one.
  if (/^(\d+(\.\d+){0,3}\.?|[IVX]{1,5}\.)\s+\p{Lu}/u.test(text) && words.length <= 8) return text;
  if (SECTION_WORDS.test(text.replace(/^\d+(\.\d+)*\.?\s+/, ""))) return text;
  if (words.length <= 8 && text === text.toUpperCase() && /\p{Lu}{3}/u.test(text)) return text;
  return null;
}

/**
 * The text as units, each tagged with the section it falls under. A
 * heading becomes a unit of its own (it would otherwise run into the
 * sentence after it), which leaves the chunk text unchanged: units are
 * joined with a space either way. `state` carries the current section
 * across pages.
 */
function toUnits(
  text: string,
  page: number | null,
  chunkSize: number,
  state: { section: string | null } = { section: null }
): Unit[] {
  const units: Unit[] = [];
  let block: string[] = [];
  const flush = () => {
    if (!block.length) return;
    for (const sentence of splitSentences(block.join("\n"))) {
      for (const t of wordCount(sentence) > chunkSize ? splitLongSentence(sentence, chunkSize) : [sentence]) {
        units.push({ text: t, words: wordCount(t), page, section: state.section });
      }
    }
    block = [];
  };
  for (const line of text.split("\n")) {
    // A table row stays one unit, never split into "sentences" or merged
    // with the next row: its cells only make sense together.
    if (isTableRow(line)) {
      flush();
      const row = line.trim();
      units.push({ text: row, words: wordCount(row), page, section: state.section, table: true });
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      flush();
      state.section = heading;
      units.push({ text: heading, words: wordCount(heading), page, section: heading });
    } else {
      block.push(line);
    }
  }
  flush();
  return units;
}

/** The section most of a chunk's words fall under. */
function sectionOf(units: Unit[]): string | null {
  const words = new Map<string, number>();
  for (const u of units) if (u.section) words.set(u.section, (words.get(u.section) ?? 0) + u.words);
  let best: string | null = null;
  for (const [section, n] of words) if (best === null || n > words.get(best)!) best = section;
  return best;
}

function packUnits(units: Unit[], chunkSize: number, overlap: number): PagedChunk[] {
  const chunks: PagedChunk[] = [];
  let current: Unit[] = [];
  let currentWords = 0;

  const emit = () => {
    const pages = current.map((u) => u.page).filter((p): p is number => p !== null);
    chunks.push({
      // Consecutive table rows keep their line breaks; everything else is
      // joined with a space, as before.
      content: current.map((u, i) => (i > 0 && u.table && current[i - 1].table ? "\n" : i > 0 ? " " : "") + u.text).join(""),
      section: sectionOf(current),
      pageStart: pages.length ? Math.min(...pages) : null,
      pageEnd: pages.length ? Math.max(...pages) : null,
    });
  };

  for (const unit of units) {
    if (currentWords + unit.words > chunkSize && current.length > 0) {
      emit();

      // Seed the next chunk with trailing sentences worth up to `overlap`
      // words, never the whole previous chunk (that would loop forever).
      const carried: Unit[] = [];
      let carriedWords = 0;
      for (let i = current.length - 1; i > 0; i--) {
        if (carriedWords + current[i].words > overlap) break;
        carried.unshift(current[i]);
        carriedWords += current[i].words;
      }
      // Drop the overlap if it would push the next chunk over size anyway.
      if (carriedWords + unit.words > chunkSize) {
        current = [];
        currentWords = 0;
      } else {
        current = carried;
        currentWords = carriedWords;
      }
    }
    current.push(unit);
    currentWords += unit.words;
  }

  if (current.length > 0) emit();
  return chunks;
}

/** Like chunkText, with each chunk's section (for unpaged documents). */
export function chunkTextWithSections(
  text: string,
  { chunkSize = DEFAULT_CHUNK_WORDS, overlap = DEFAULT_OVERLAP_WORDS }: ChunkOptions = {}
): PagedChunk[] {
  return packUnits(toUnits(text, null, chunkSize), chunkSize, overlap);
}

export function chunkText(
  text: string,
  { chunkSize = DEFAULT_CHUNK_WORDS, overlap = DEFAULT_OVERLAP_WORDS }: ChunkOptions = {}
): string[] {
  return packUnits(toUnits(text, null, chunkSize), chunkSize, overlap).map((c) => c.content);
}

/**
 * Chunks a paged document (one string per page, in order). Chunks still
 * flow across page breaks — a passage isn't cut short just because the
 * page ended — but each one records the page range it spans.
 */
export function chunkPages(
  pages: string[],
  { chunkSize = DEFAULT_CHUNK_WORDS, overlap = DEFAULT_OVERLAP_WORDS }: ChunkOptions = {}
): PagedChunk[] {
  const state = { section: null as string | null };
  const units = pages.flatMap((text, i) => toUnits(text, i + 1, chunkSize, state));
  return packUnits(units, chunkSize, overlap);
}
