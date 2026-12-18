"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { passageSpans } from "@/lib/pdf-highlight";

type Box = { page: number; left: number; top: number; width: number; height: number };
type RenderedPage = { number: number; width: number; height: number; url: string };

// PDFs already downloaded in this tab, by document id.
const pdfCache = new Map<string, Promise<ArrayBuffer>>();
function loadPdf(documentId: string): Promise<ArrayBuffer> {
  let pending = pdfCache.get(documentId);
  if (!pending) {
    pending = fetch(`/api/documents/${documentId}/file`).then((res) => {
      if (!res.ok) throw new Error(`The PDF couldn't be loaded (HTTP ${res.status}).`);
      return res.arrayBuffer();
    });
    pending.catch(() => pdfCache.delete(documentId));
    pdfCache.set(documentId, pending);
  }
  return pending;
}

const MAX_PAGES = 3;

/**
 * The cited pages of a PDF, drawn with pdf.js (through unpdf, which also
 * reads PDFs on the server), with the passage's words highlighted. The
 * passage is found among the page's own text pieces (lib/pdf-highlight.ts).
 */
export function PdfPassageView({
  documentId,
  passage,
  pageStart,
  pageEnd,
}: {
  documentId: string;
  passage: string;
  pageStart: number | null;
  pageEnd: number | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<RenderedPage[]>([]);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPages([]);
    setBoxes([]);
    (async () => {
      const width = Math.max(280, (containerRef.current?.clientWidth ?? 480) - 32);
      // unpdf's build of pdf.js, the one the server reads PDFs with; it
      // needs no separate worker file.
      const [{ getDocument, Util }, data] = await Promise.all([import("unpdf/pdfjs"), loadPdf(documentId)]);
      // pdf.js takes ownership of the bytes it's given: a copy keeps the cache usable.
      const pdf = await getDocument({ data: new Uint8Array(data.slice(0)), useSystemFonts: true }).promise;
      try {
        const first = Math.min(Math.max(1, pageStart ?? 1), pdf.numPages);
        const last = Math.min(pdf.numPages, Math.max(first, pageEnd ?? first), first + MAX_PAGES - 1);
        const rendered: RenderedPage[] = [];
        const pieces: string[] = [];
        const placed: (Omit<Box, "page"> & { page: number })[] = [];
        for (let number = first; number <= last; number++) {
          const page = await pdf.getPage(number);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: width / base.width });
          const ratio = Math.min(2, window.devicePixelRatio || 1);
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width * ratio);
          canvas.height = Math.floor(viewport.height * ratio);
          const context = canvas.getContext("2d")!;
          context.scale(ratio, ratio);
          await page.render({ canvasContext: context, canvas, viewport } as any).promise;
          rendered.push({ number, width: viewport.width, height: viewport.height, url: canvas.toDataURL("image/png") });
          const content = await page.getTextContent();
          for (const item of content.items) {
            if (!("str" in item) || !item.str) continue;
            const tx = Util.transform(viewport.transform, item.transform);
            const height = Math.hypot(tx[2], tx[3]);
            pieces.push(item.str);
            placed.push({ page: number, left: tx[4], top: tx[5] - height, width: item.width * viewport.scale, height });
          }
        }
        if (cancelled) return;
        setPages(rendered);
        // A line the passage starts or ends in is marked only from or up
        // to its words, in proportion to its characters.
        setBoxes(
          passageSpans(pieces, passage)
            .map(({ piece, start, end }) => {
              const box = placed[piece];
              const length = [...pieces[piece]].length || 1;
              return { ...box, left: box.left + (box.width * start) / length, width: (box.width * (end - start)) / length };
            })
            .filter((b) => b.width > 0)
        );
      } finally {
        await pdf.loadingTask.destroy();
      }
    })()
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : "The PDF couldn't be shown."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [documentId, passage, pageStart, pageEnd]);

  // The first highlight, in view.
  useEffect(() => {
    if (!boxes.length) return;
    requestAnimationFrame(() =>
      containerRef.current?.querySelector("[data-pdf-highlight]")?.scrollIntoView({ block: "center", behavior: "smooth" })
    );
  }, [boxes]);

  return (
    <div ref={containerRef} className="flex-1 overflow-y-auto bg-ink-800">
      <div className="flex items-center justify-between gap-2 px-4 py-1.5 border-b border-ink-600 text-[11px] text-paper-400 bg-ink-850 sticky top-0 z-10">
        <span>
          {loading
            ? "Drawing the page…"
            : error
              ? "The page couldn't be drawn."
              : boxes.length
                ? `The passage, highlighted on page ${pages.length > 1 ? `${pages[0].number}–${pages.at(-1)!.number}` : pages[0]?.number}`
                : `Page ${pages[0]?.number ?? ""}: the passage's words weren't found on it (a scan, or text read differently)`}
        </span>
        <a
          href={`/api/documents/${documentId}/file${pageStart ? `#page=${pageStart}` : ""}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 hover:text-brass-300 shrink-0"
        >
          Whole PDF <ExternalLink size={10} />
        </a>
      </div>
      {loading && (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-paper-400">
          <Loader2 size={14} className="animate-spin" /> Opening the PDF…
        </div>
      )}
      {error && <p className="px-5 py-10 text-center text-sm text-paper-400">{error}</p>}
      <div className="flex flex-col items-center gap-3 p-4">
        {pages.map((p) => (
          <div key={p.number} className="relative shadow-card" style={{ width: p.width, height: p.height }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt={`Page ${p.number}`} width={p.width} height={p.height} className="block bg-white" />
            {boxes
              .filter((b) => b.page === p.number)
              .map((b, i) => (
                <span
                  key={i}
                  {...(i === 0 && p.number === boxes[0].page ? { "data-pdf-highlight": "" } : {})}
                  className="absolute rounded-[2px] bg-brass-300/40 mix-blend-multiply ring-1 ring-brass-400/50"
                  style={{ left: b.left - 1, top: b.top - 1, width: b.width + 2, height: b.height + 3 }}
                />
              ))}
          </div>
        ))}
      </div>
    </div>
  );
}
