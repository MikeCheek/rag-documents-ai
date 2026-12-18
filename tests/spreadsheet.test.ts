import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { extractText, isSupportedFile } from "@/lib/rag/extract-text";

async function workbook(build: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  build(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("Excel workbooks", () => {
  it("turns each sheet into a heading and a table", async () => {
    const buffer = await workbook((wb) => {
      const sales = wb.addWorksheet("Sales");
      sales.addRow(["Region", "Q1", "Total"]);
      sales.addRow(["North | East", 120, { formula: "B2*2", result: 240 }]);
      sales.addRow(["South", 80, new Date("2026-03-31T00:00:00Z")]);
      wb.addWorksheet("Empty");
      wb.addWorksheet("Notes").addRow(["Line one\nline two"]);
    });
    const { text, pages } = await extractText(buffer, "report.xlsx", "application/octet-stream");
    expect(pages).toBeNull();
    expect(text).toContain("## Sales\n\n| Region | Q1 | Total |\n| --- | --- | --- |");
    // Formulas keep their result; pipes are escaped; dates are ISO days.
    expect(text).toContain("| North \\| East | 120 | 240 |");
    expect(text).toContain("| South | 80 | 2026-03-31 |");
    // An empty sheet is left out; line breaks inside a cell are flattened.
    expect(text).not.toContain("## Empty");
    expect(text).toContain("## Notes\n\n| Line one line two |");
  });

  it("is accepted for upload", () => {
    expect(isSupportedFile("data.xlsx", "application/octet-stream")).toBe(true);
    expect(isSupportedFile("old.xls", "application/vnd.ms-excel")).toBe(false);
  });

  it("says so when there's nothing in it", async () => {
    const buffer = await workbook((wb) => { wb.addWorksheet("Blank"); });
    await expect(extractText(buffer, "blank.xlsx", "")).rejects.toThrow(/no cells/);
  });
});
