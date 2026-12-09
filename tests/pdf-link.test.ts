import { beforeEach, describe, expect, it, vi } from "vitest";

const responses = new Map<string, { contentType: string; body: string }>();
const requested: string[] = [];
vi.mock("@/lib/agent/ssrf-guard", () => ({
  guardedRequest: async (url: string) => {
    requested.push(url);
    const r = responses.get(url);
    if (!r) throw new Error("unreachable");
    const body = Buffer.from(r.body);
    return { status: 200, ok: true, text: r.body, body, contentType: r.contentType, truncated: false, finalUrl: url };
  },
}));

const { detectPdfs, findPdfLink, isPdfUrl, probePdfUrl } = await import("@/lib/web/pdf-link");

const page = "https://journal.example.org/articles/42";

describe("findPdfLink", () => {
  it("prefers citation_pdf_url, resolving relative URLs", () => {
    const html = `<head><meta name="citation_title" content="X">
      <meta content="/articles/42.pdf" name="citation_pdf_url"></head>
      <body><a href="/other.pdf">Download PDF</a></body>`;
    expect(findPdfLink(html, page)).toBe("https://journal.example.org/articles/42.pdf");
  });

  it("uses <link type=application/pdf>", () => {
    expect(findPdfLink(`<link rel="alternate" type="application/pdf" href="https://cdn.example.org/p.pdf">`, page)).toBe(
      "https://cdn.example.org/p.pdf"
    );
  });

  it("maps arXiv abstract pages to their PDF", () => {
    expect(findPdfLink("<html></html>", "https://arxiv.org/abs/2401.01234v2")).toBe("https://arxiv.org/pdf/2401.01234v2");
  });

  it("takes a lone PDF link, or the one labeled as the PDF among several", () => {
    expect(findPdfLink(`<a href="report.pdf">Annual report</a>`, page)).toBe("https://journal.example.org/articles/report.pdf");
    const several = `<a href="/privacy.pdf">Privacy</a><a href="/terms.pdf">Terms</a><a href="/paper.pdf"><span>Full text</span> (PDF)</a>`;
    expect(findPdfLink(several, page)).toBe("https://journal.example.org/paper.pdf");
  });

  it("finds nothing when several unlabeled PDFs make it ambiguous, or none exist", () => {
    expect(findPdfLink(`<a href="/a.pdf">A</a><a href="/b.pdf">B</a>`, page)).toBeNull();
    expect(findPdfLink(`<a href="/about">About</a><a href="javascript:x.pdf">PDF</a>`, page)).toBeNull();
  });

  it("recognizes PDF URLs by path, not query", () => {
    expect(isPdfUrl("https://a.org/files/x.PDF?download=1")).toBe(true);
    expect(isPdfUrl("https://a.org/view?file=x.pdf")).toBe(false);
  });
});

describe("detecting PDFs behind web results", () => {
  beforeEach(() => {
    responses.clear();
    requested.length = 0;
  });

  it("checks only results not checked yet, and records 'none' as null", async () => {
    responses.set("https://a.org/paper", { contentType: "text/html", body: `<meta name="citation_pdf_url" content="https://a.org/paper.pdf">` });
    responses.set("https://b.org/blog", { contentType: "text/html; charset=utf-8", body: "<p>No PDFs here.</p>" });
    responses.set("https://c.org/download?id=7", { contentType: "application/pdf", body: "%PDF-1.7" });

    const out = await detectPdfs([
      { kind: "web", title: "Paper", url: "https://a.org/paper", retrievedAt: "" },
      { kind: "web", title: "Blog", url: "https://b.org/blog", retrievedAt: "" },
      { kind: "web", title: "File", url: "https://c.org/download?id=7", retrievedAt: "" },
      { kind: "web", title: "Read", url: "https://d.org/read", retrievedAt: "", read: true, pdfUrl: null },
      { kind: "web", title: "Direct", url: "https://e.org/x.pdf", retrievedAt: "" },
    ]);
    expect(out.map((s) => s.pdfUrl)).toEqual([
      "https://a.org/paper.pdf",
      null,
      "https://c.org/download?id=7",
      null,
      "https://e.org/x.pdf",
    ]);
    // Already-checked and .pdf URLs weren't fetched.
    expect(requested).not.toContain("https://d.org/read");
    expect(requested).not.toContain("https://e.org/x.pdf");
  });

  it("treats an unreachable page as having no PDF, and caches the answer", async () => {
    expect(await probePdfUrl("https://down.example/x")).toBeNull();
    responses.set("https://down.example/x", { contentType: "text/html", body: `<a href="y.pdf">PDF</a>` });
    expect(await probePdfUrl("https://down.example/x")).toBeNull();
    expect(requested.filter((u) => u === "https://down.example/x")).toHaveLength(1);
  });
});
