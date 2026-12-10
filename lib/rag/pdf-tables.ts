// Tables in PDFs. pdf.js gives text as positioned items; joined in order,
// a table comes out as its cells run together ("Model Params Score A 7B
// 61.2 B 13B 64.8"), which loses which number belongs to which column.
// Here, runs of lines that look like table rows are rewritten as
// "| a | b | c |" rows. All other text is exactly what it was: the same
// items joined the same way as unpdf's extractText.

export type PdfTextItem = {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  hasEOL: boolean;
};

type Line = { items: PdfTextItem[]; y: number; fontSize: number };

/** The text pdf.js-based extraction always produced: items in order, newline at each EOL. */
function plainText(items: PdfTextItem[]): string {
  return items.map((item) => item.str + (item.hasEOL ? "\n" : "")).join("");
}

/**
 * Visual lines: items up to each end-of-line mark, then neighbours at the
 * same height merged (some PDFs end a "line" after every table cell).
 */
function visualLines(items: PdfTextItem[]): Line[] {
  const raw: PdfTextItem[][] = [];
  let current: PdfTextItem[] = [];
  for (const item of items) {
    current.push(item);
    if (item.hasEOL) {
      raw.push(current);
      current = [];
    }
  }
  if (current.length) raw.push(current);

  const lines: Line[] = [];
  for (const group of raw) {
    const visible = group.filter((i) => i.str.trim());
    const y = visible.length ? visible[0].y : group[0].y;
    const fontSize = Math.max(1, ...visible.map((i) => i.fontSize));
    const last = lines[lines.length - 1];
    if (last && visible.length && Math.abs(last.y - y) < Math.min(last.fontSize, fontSize) * 0.5) {
      last.items.push(...group);
      last.fontSize = Math.max(last.fontSize, fontSize);
    } else {
      lines.push({ items: [...group], y, fontSize });
    }
  }
  return lines;
}

/** A line's cells: text split wherever the horizontal gap is wider than about a word space. */
export function cellsOf(items: PdfTextItem[]): string[] {
  const visible = items.filter((i) => i.str.trim()).sort((a, b) => a.x - b.x);
  const cells: string[] = [];
  let cell = "";
  let end = -Infinity;
  for (const item of visible) {
    const gap = item.x - end;
    if (cell && gap > Math.max(item.fontSize, 4) * 1.2) {
      cells.push(cell.trim());
      cell = "";
    } else if (cell && gap > item.fontSize * 0.15 && !/\s$/.test(cell) && !/^\s/.test(item.str)) {
      cell += " ";
    }
    cell += item.str;
    end = item.x + item.width;
  }
  if (cell.trim()) cells.push(cell.trim());
  return cells;
}

/**
 * Whether cells look like a table row: three or more, or two short ones
 * (two long ones are more likely a two-column page layout).
 */
function isRow(cells: string[]): boolean {
  if (cells.length >= 3) return cells.every((c) => c.length <= 60);
  return cells.length === 2 && cells.every((c) => c.length <= 30);
}

const MIN_ROWS = 3;

/** A page's text, with tables as "| a | b |" rows (see the top of this file). */
export function pageTextWithTables(items: PdfTextItem[]): string {
  const lines = visualLines(items);
  const cells = lines.map((l) => cellsOf(l.items));
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    while (j < lines.length && isRow(cells[j])) j++;
    if (j - i >= MIN_ROWS) {
      const rows = cells.slice(i, j).map((c) => `| ${c.map((s) => s.replace(/\|/g, "/")).join(" | ")} |`);
      // On lines of their own, so chunking keeps them apart.
      const before = out.length && !out[out.length - 1].endsWith("\n") ? "\n" : "";
      out.push(`${before}${rows.join("\n")}\n`);
      i = j;
    } else {
      const end = Math.max(j, i + 1);
      for (let k = i; k < end; k++) out.push(plainText(lines[k].items));
      i = end;
    }
  }
  return out.join("");
}

/** Whether a line of extracted text is a table row written by pageTextWithTables. */
export function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.length > 2 && t.startsWith("| ") && t.endsWith(" |");
}
