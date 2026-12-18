import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";

vi.mock("@/lib/activity", () => ({ markActivity: () => {} }));
import { POST } from "@/app/api/attachments/route";

function upload(name: string, body: BlobPart, type = "") {
  const form = new FormData();
  form.append("file", new File([body], name, { type }));
  return POST(new NextRequest("http://localhost/api/attachments", { method: "POST", body: form }));
}

describe("POST /api/attachments", () => {
  it("returns a script's text", async () => {
    const res = await upload("clean.py", "import os\nprint(os.getcwd())\n", "text/x-python");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: "clean.py", text: "import os\nprint(os.getcwd())\n", chars: 29 });
  });

  it("reads an Excel workbook", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Budget").addRows([["Item", "Cost"], ["Laptop", 900]]);
    const res = await upload("budget.xlsx", Buffer.from(await wb.xlsx.writeBuffer()));
    expect(res.status).toBe(200);
    expect((await res.json()).text).toContain("| Laptop | 900 |");
  });

  it("refuses formats it can't read, and empty files", async () => {
    expect((await upload("movie.mp4", new Uint8Array([0, 1, 2]), "video/mp4")).status).toBe(415);
    const empty = await upload("empty.txt", "   ");
    expect(empty.status).toBe(422);
    expect((await empty.json()).error).toMatch(/No text was found/);
  });
});
