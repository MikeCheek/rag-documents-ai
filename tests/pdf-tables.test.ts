import { describe, expect, it } from "vitest";
import { cellsOf, pageTextWithTables, type PdfTextItem } from "@/lib/rag/pdf-tables";

// Text items laid out like pdf.js reports them: x/y in points, ~0.5 em per character.
const item = (str: string, x: number, y: number, hasEOL = false, fontSize = 10): PdfTextItem => ({
  str,
  x,
  y,
  width: str.length * fontSize * 0.5,
  fontSize,
  hasEOL,
});
const row = (cells: string[], y: number, xs = [50, 200, 300]) => cells.map((c, i) => item(c, xs[i], y, i === cells.length - 1));

describe("PDF tables", () => {
  it("leaves prose exactly as plain extraction gives it", () => {
    const items = [item("The results are shown below, and they", 50, 700, true), item("hold for every model we tried.", 50, 688, true)];
    expect(pageTextWithTables(items)).toBe("The results are shown below, and they\nhold for every model we tried.\n");
  });

  it("writes a table's lines as rows of cells", () => {
    const items = [
      item("Table 1 compares the models.", 50, 720, true),
      ...row(["Model", "Params", "Score"], 700),
      ...row(["Alpha", "7B", "61.2"], 688),
      ...row(["Beta", "13B", "64.8"], 676),
      item("Beta scores higher.", 50, 650, true),
    ];
    expect(pageTextWithTables(items)).toBe(
      "Table 1 compares the models.\n| Model | Params | Score |\n| Alpha | 7B | 61.2 |\n| Beta | 13B | 64.8 |\nBeta scores higher.\n"
    );
  });

  it("merges cells that each end their own line, when they sit at the same height", () => {
    const perCell = (cells: string[], y: number) => cells.map((c, i) => item(c, [50, 200, 300][i], y, true));
    const items = [...perCell(["A", "B", "C"], 700), ...perCell(["1", "2", "3"], 688), ...perCell(["4", "5", "6"], 676)];
    expect(pageTextWithTables(items)).toBe("| A | B | C |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n");
  });

  it("doesn't take a two-column page layout for a table", () => {
    const left = "Our method improves the baseline by a wide margin";
    const right = "and the gains hold across every dataset we tested";
    const items = [0, 1, 2, 3].flatMap((k) => [item(left, 50, 700 - k * 12), item(right, 320, 700 - k * 12, true)]);
    expect(pageTextWithTables(items)).not.toContain("|");
  });

  it("needs three rows: two aligned lines stay text", () => {
    const items = [...row(["Name", "Value", "Unit"], 700), ...row(["Mass", "12", "kg"], 688)];
    expect(pageTextWithTables(items)).not.toContain("|");
  });

  it("splits cells on wide gaps only", () => {
    expect(cellsOf([item("Total", 50, 0), item("cost", 77, 0), item("42", 200, 0)])).toEqual(["Total cost", "42"]);
  });
});

/** A one-page PDF with each string drawn at (x, y): enough for pdf.js to read back. */
function buildPdf(texts: { s: string; x: number; y: number }[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = texts.map((t) => `BT /F1 10 Tf ${t.x} ${t.y} Td (${esc(t.s)}) Tj ET`).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

describe("PDF tables, read from a real PDF", () => {
  it("extracts a drawn table as rows and keeps them together in a chunk", async () => {
    const { extractText } = await import("@/lib/rag/extract-text");
    const { chunkPages } = await import("@/lib/rag/chunk");
    const cells = [
      ["Model", "Params", "Score"],
      ["Alpha", "7B", "61.2"],
      ["Beta", "13B", "64.8"],
    ];
    const texts = [
      { s: "Results of the comparison.", x: 72, y: 720 },
      ...cells.flatMap((r, i) => r.map((s, j) => ({ s, x: [72, 220, 320][j], y: 690 - i * 14 }))),
      { s: "Beta scores higher.", x: 72, y: 630 },
    ];
    const { pages } = await extractText(buildPdf(texts), "t.pdf", "application/pdf");
    expect(pages![0]).toContain("| Model | Params | Score |\n| Alpha | 7B | 61.2 |\n| Beta | 13B | 64.8 |");
    const [chunk] = chunkPages(pages!);
    expect(chunk.content).toContain("| Alpha | 7B | 61.2 |\n| Beta | 13B | 64.8 |");
    expect(chunk.content).toContain("Results of the comparison.");
  }, 30_000);
});
