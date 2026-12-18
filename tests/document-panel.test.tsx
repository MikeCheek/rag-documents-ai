// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DocumentPanel } from "@/components/DocumentPanel";
import type { Source } from "@/types";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const chunks = [
  "The sensor sits on the I2C bus. Its address is 0x76 by default.",
  "Its address is 0x76 by default. Pull SDO high for 0x77 instead.",
  "Power it from 3.3 V only.",
];
const segments = [
  { chunkIndex: 0, text: chunks[0], pageStart: 1, pageEnd: 1 },
  { chunkIndex: 1, text: "Pull SDO high for 0x77 instead.", pageStart: 1, pageEnd: 1 },
  { chunkIndex: 2, text: chunks[2], pageStart: 2, pageEnd: 2 },
];
const source = (i: number): Source => ({
  chunkId: 100 + i, documentId: "doc-1", documentName: "BME680.pdf", content: chunks[i],
  similarity: 0.8, relevanceScore: 0.8, pageStart: segments[i].pageStart, pageEnd: segments[i].pageEnd, chunkIndex: i,
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

async function mount(activeIndex: number, onSelect = vi.fn()) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    document: { id: "doc-1", name: "BME680.pdf", status: "ready", sourceUrl: null },
    original: { fileName: "BME680.pdf", mimeType: "application/pdf", sizeBytes: 1000 },
    segments,
  }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const render = async (index: number) => {
    await act(async () => {
      root!.render(createElement(DocumentPanel, {
        sources: [source(1), source(2)], activeIndex: index, onSelect, onClose: () => {},
      }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  await render(activeIndex);
  return { fetchMock, onSelect, render };
}

describe("DocumentPanel", () => {
  it("shows the document with the cited passage highlighted, shared sentences included", async () => {
    await mount(0);
    const marks = [...host!.querySelectorAll("mark")].map((m) => m.textContent);
    expect(marks).toEqual(["Its address is 0x76 by default.", "Pull SDO high for 0x77 instead."]);
    expect(host!.querySelector("[data-passage]")?.textContent).toBe("Its address is 0x76 by default.");
    expect(host!.textContent).toContain("Page 2");
  });

  it("moves to another citation without loading the document again", async () => {
    const { fetchMock, onSelect, render } = await mount(0);
    const chip = [...host!.querySelectorAll("button")].find((b) => b.textContent === "2")!;
    act(() => chip.click());
    expect(onSelect).toHaveBeenCalledWith(1);
    await render(1);
    expect([...host!.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["Power it from 3.3 V only."]);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("offers the passages list and, for a PDF, the page", async () => {
    await mount(1);
    const tabs = [...host!.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
    expect(tabs).toEqual(["Document", "Passages (2)", "PDF"]);
    vi.doMock("unpdf/pdfjs", () => ({ getDocument: () => ({ promise: new Promise(() => {}) }), Util: {} }));
    act(() => (host!.querySelectorAll('[role="tab"]')[2] as HTMLButtonElement).click());
    const whole = [...host!.querySelectorAll("a")].find((a) => a.textContent?.includes("Whole PDF"));
    expect(whole?.getAttribute("href")).toBe("/api/documents/doc-1/file#page=2");
    expect(host!.textContent).toContain("Drawing the page");
  });
});
