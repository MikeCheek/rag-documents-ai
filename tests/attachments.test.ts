import { describe, expect, it } from "vitest";
import { attachmentBudgetChars, parseChatFiles, withFiles } from "@/lib/rag/attachments";
import { extractText, fileExtension, isSupportedFile } from "@/lib/rag/extract-text";

describe("attached files", () => {
  it("keeps small files whole and shares what's left among the large ones", () => {
    const files = parseChatFiles([
      { name: "small.py", text: "print('hi')" },
      { name: "big.md", text: "a".repeat(10_000) },
      { name: "bigger.txt", text: "b".repeat(20_000) },
    ], 6_011);
    if (typeof files === "string") throw new Error(files);
    expect(files[0]).toMatchObject({ text: "print('hi')", truncated: false, chars: 11 });
    expect(files[1]).toMatchObject({ truncated: true, chars: 10_000 });
    expect(files[1].text).toHaveLength(3_000);
    expect(files[2].text).toHaveLength(3_000);
  });

  it("refuses too many files, missing text and empty text", () => {
    expect(parseChatFiles(Array.from({ length: 6 }, () => ({ name: "a.txt", text: "x" })), 1000)).toMatch(/at most 5/);
    expect(parseChatFiles([{ name: "a.txt" }], 1000)).toMatch(/has no text/);
    expect(parseChatFiles([{ name: "a.txt", text: "   " }], 1000)).toMatch(/no text the model/);
    expect(parseChatFiles(undefined, 1000)).toEqual([]);
  });

  it("sizes the budget to the model's window", () => {
    expect(attachmentBudgetChars(12_800)).toBe(14_784);
    expect(attachmentBudgetChars(1_000_000)).toBe(120_000);
    expect(attachmentBudgetChars(1_000)).toBe(4_000);
  });

  it("puts each file after the question in a fence it can't close", () => {
    const text = withFiles("What does this do?", [
      { name: "run.py", text: "x = 1\n```\nnot the end", chars: 40, truncated: true },
    ]);
    expect(text).toContain('[Attached file "run.py" (the first 21 of 40 characters: the rest didn\'t fit)]');
    expect(text).toContain("````python\nx = 1\n```\nnot the end\n````");
    expect(withFiles("Hi", [])).toBe("Hi");
  });
});

describe("text and code files", () => {
  it("reads code, config and data files as text, by extension", async () => {
    expect(isSupportedFile("script.py", "")).toBe(true);
    expect(isSupportedFile("config.yaml", "application/octet-stream")).toBe(true);
    expect(isSupportedFile("Dockerfile", "")).toBe(true);
    expect(isSupportedFile("photo.heic", "")).toBe(false);
    expect(fileExtension("Makefile")).toBe("makefile");
    const { text } = await extractText(Buffer.from("def f():\n    return 1\n"), "f.py", "text/x-python");
    expect(text).toBe("def f():\n    return 1\n");
  });

  it("refuses binary data with a text extension", async () => {
    await expect(extractText(Buffer.from([0x50, 0x4b, 0x00, 0x01]), "data.json", "")).rejects.toThrow(/isn't a text file/);
  });
});
