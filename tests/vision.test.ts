import { describe, expect, it } from "vitest";
import { imageDocumentText, imageMimeType, parseChatImage, withAttachment, MAX_IMAGE_BYTES } from "@/lib/rag/vision";

describe("imageMimeType", () => {
  it("trusts the extension first", () => {
    expect(imageMimeType("photo.JPG")).toBe("image/jpeg");
    expect(imageMimeType("chart.png", "application/octet-stream")).toBe("image/png");
    expect(imageMimeType("scan.webp")).toBe("image/webp");
  });
  it("falls back to a supported claimed type", () => {
    expect(imageMimeType("pasted", "image/png")).toBe("image/png");
  });
  it("rejects everything else", () => {
    expect(imageMimeType("anim.gif", "image/gif")).toBeNull();
    expect(imageMimeType("doc.pdf", "application/pdf")).toBeNull();
    expect(imageMimeType("x.svg", "image/svg+xml")).toBeNull();
  });
});

describe("imageDocumentText", () => {
  it("combines the description and real OCR text", () => {
    const text = imageDocumentText("A bar chart of sales.", "Q1 120\nQ2 140\nTotal revenue 260");
    expect(text).toContain("Image description:\nA bar chart of sales.");
    expect(text).toContain("Text in the image (OCR):\nQ1 120");
  });
  it("drops OCR noise from photos", () => {
    expect(imageDocumentText("A cat on a sofa.", "~ | .. ' a")).toBe("Image description:\nA cat on a sofa.");
  });
  it("keeps OCR alone when there's no description", () => {
    expect(imageDocumentText(null, "Meeting notes: ship on Friday")).toBe(
      "Text in the image (OCR):\nMeeting notes: ship on Friday"
    );
  });
  it("is empty when neither has anything", () => {
    expect(imageDocumentText(null, "  ")).toBe("");
  });
});

describe("withAttachment", () => {
  it("appends the description for the model", () => {
    expect(withAttachment("What does it say?", { name: "sign.jpg", description: "A sign reading EXIT." })).toBe(
      'What does it say?\n\n[Attached image "sign.jpg": A sign reading EXIT.]'
    );
  });
  it("leaves questions without an image alone", () => {
    expect(withAttachment("Hi", null)).toBe("Hi");
  });
});

describe("parseChatImage", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
  it("is null when nothing is attached", () => {
    expect(parseChatImage(undefined)).toBeNull();
  });
  it("accepts a data URL", () => {
    const r = parseChatImage({ name: "a.png", mimeType: "image/png", data: `data:image/png;base64,${png}` });
    expect(r).toMatchObject({ name: "a.png", mimeType: "image/png" });
    expect(typeof r === "object" && r?.data.length).toBe(4);
  });
  it("refuses other types, empty data and oversized images", () => {
    expect(typeof parseChatImage({ name: "a.gif", mimeType: "image/gif", data: png })).toBe("string");
    expect(typeof parseChatImage({ name: "a.png", data: "" })).toBe("string");
    const big = Buffer.alloc(MAX_IMAGE_BYTES + 1).toString("base64");
    expect(parseChatImage({ name: "a.png", data: big })).toMatch(/over 8 MB/);
  });
});
