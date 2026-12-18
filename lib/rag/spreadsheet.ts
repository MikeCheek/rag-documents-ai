// Excel workbooks (.xlsx) as text: each sheet becomes a heading and a
// Markdown table ("| a | b |" rows, the same shape PDF tables are given in
// lib/rag/pdf-tables.ts), so its rows can be split into passages, searched
// and quoted like any other text.

/** Rows past this per sheet are left out, with a note: a huge export would swamp the Shelf. */
const MAX_ROWS_PER_SHEET = 5_000;
/** Cells are cut to this many characters. */
const MAX_CELL_CHARS = 500;

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    // Formulas keep their computed result; rich text and hyperlinks their text.
    if ("result" in v) return cellText(v.result);
    if (Array.isArray(v.richText)) return (v.richText as { text?: string }[]).map((r) => r.text ?? "").join("");
    if (typeof v.text === "string") return v.text;
    if ("error" in v) return String(v.error);
    return "";
  }
  return String(value);
}

function clean(text: string): string {
  const flat = text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
  return flat.length > MAX_CELL_CHARS ? `${flat.slice(0, MAX_CELL_CHARS - 1)}…` : flat;
}

export async function spreadsheetToText(buffer: Buffer): Promise<string> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  // A copy as ArrayBuffer: exceljs's typings want one.
  await workbook.xlsx.load(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer);
  const sections: string[] = [];
  workbook.eachSheet((sheet) => {
    const rows: string[][] = [];
    let skipped = 0;
    sheet.eachRow({ includeEmpty: false }, (row) => {
      if (rows.length >= MAX_ROWS_PER_SHEET) {
        skipped++;
        return;
      }
      const values = Array.isArray(row.values) ? (row.values as unknown[]).slice(1) : [];
      const cells = values.map((v) => clean(cellText(v)));
      if (cells.some(Boolean)) rows.push(cells);
    });
    if (!rows.length) return;
    const width = Math.max(...rows.map((r) => r.length));
    const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
    const [header, ...body] = rows.map(pad);
    const lines = [
      `## ${sheet.name}`,
      "",
      `| ${header.join(" | ")} |`,
      `| ${header.map(() => "---").join(" | ")} |`,
      ...body.map((r) => `| ${r.join(" | ")} |`),
    ];
    if (skipped) lines.push("", `(${skipped.toLocaleString("en-US")} more rows not included.)`);
    sections.push(lines.join("\n"));
  });
  if (!sections.length) throw new Error("The workbook has no cells with values.");
  return sections.join("\n\n");
}
