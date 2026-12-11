"use client";

import { SkeletonBar, TextSkeleton } from "@/components/Skeleton";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Info,
  Loader2,
  Search,
  X,
} from "lucide-react";
import type { DocumentRecord } from "@/types";
import { findFocusSegment } from "@/lib/rag/document-text";
import { cn, formatBytes, relativeTime } from "@/lib/utils";

type Segment = { chunkIndex: number; text: string; pageStart: number | null; pageEnd: number | null };
type Original = { fileName: string; mimeType: string; sizeBytes: number };
type View = "original" | "text";

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The Shelf's reader for one document. A kept original PDF is shown as
 * the PDF itself; every document (including those uploaded before
 * originals were kept) can be read as text, rebuilt from its passages.
 * `?chunk=N` opens the text at passage N, e.g. from a cited source.
 */
export default function DocumentReaderPage({ params }: { params: { id: string } }) {
  const [document_, setDocument] = useState<DocumentRecord | null>(null);
  const [original, setOriginal] = useState<Original | null>(null);
  // Phones: the summary and topics fold away, so the text starts on screen.
  const [aboutOpen, setAboutOpen] = useState(false);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("text");
  const [focusChunk, setFocusChunk] = useState<number | null>(null);
  const [focusNear, setFocusNear] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const textRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    const chunk = search.get("chunk");
    const chunkIndex = chunk !== null && /^\d+$/.test(chunk) ? Number(chunk) : null;
    setFocusChunk(chunkIndex);
    setFocusNear(search.get("near"));

    let cancelled = false;
    fetch(`/api/documents/${encodeURIComponent(params.id)}/content`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Couldn't load this document.");
        return json;
      })
      .then((json) => {
        if (cancelled) return;
        setDocument(json.document);
        setOriginal(json.original);
        setSegments(json.segments ?? []);
        // A cited passage opens in the text; otherwise a kept PDF opens as itself.
        setView(json.original?.mimeType === "application/pdf" && chunkIndex === null ? "original" : "text");
      })
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [params.id]);

  useEffect(() => {
    if (document_) window.document.title = `${document_.name} · Reading Room`;
  }, [document_]);

  // The cited passage. One that only repeated the previous passage has no
  // segment of its own, so the nearest earlier one stands in.
  // A link with words from the passage finds it by them, which still works
  // after the document was split again with other passage numbers.
  const focusSegment = useMemo(
    () => findFocusSegment(segments, focusChunk, focusNear),
    [focusChunk, focusNear, segments]
  );

  // Scroll to the cited passage once the text is on screen.
  useEffect(() => {
    if (view !== "text" || focusSegment === null) return;
    requestAnimationFrame(() =>
      window.document.getElementById(`chunk-${focusSegment}`)?.scrollIntoView({ block: "center" })
    );
  }, [view, focusSegment]);

  const isPdf = original?.mimeType === "application/pdf";
  const hasPages = segments.some((s) => s.pageStart !== null);
  const wordCount = useMemo(
    () => segments.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0),
    [segments]
  );

  // Find in document: every match, in reading order.
  const matcher = useMemo(
    () => (query.trim().length >= 2 ? new RegExp(escapeRegExp(query.trim()), "gi") : null),
    [query]
  );
  const matchCount = useMemo(() => {
    if (!matcher) return 0;
    return segments.reduce((n, s) => n + (s.text.match(matcher)?.length ?? 0), 0);
  }, [matcher, segments]);

  useEffect(() => setMatchIndex(0), [matcher]);
  useEffect(() => {
    if (!matchCount) return;
    textRef.current
      ?.querySelector(`[data-match="${matchIndex}"]`)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [matchIndex, matchCount]);

  function step(delta: number) {
    if (!matchCount) return;
    setMatchIndex((i) => (i + delta + matchCount) % matchCount);
  }

  // Splits text into plain runs and numbered <mark>s, continuing the
  // numbering across segments so "3 of 12" maps to one highlight.
  let runningMatch = 0;
  function highlight(text: string) {
    if (!matcher) return text;
    const parts: React.ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(matcher)) {
      const start = m.index ?? 0;
      if (start > last) parts.push(text.slice(last, start));
      const n = runningMatch++;
      parts.push(
        <mark
          key={start}
          data-match={n}
          className={cn(
            "rounded-sm px-0.5 text-ink-950",
            n === matchIndex ? "bg-brass-300 ring-2 ring-brass-400" : "bg-brass-400/50"
          )}
        >
          {m[0]}
        </mark>
      );
      last = start + m[0].length;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts;
  }

  if (loading) {
    return (
      <main className="h-full flex flex-col bg-ink-900 overflow-hidden" aria-busy="true" aria-label="Opening document">
        <div className="border-b border-ink-600 px-4 sm:px-6 py-3 sm:py-4">
          <div className="max-w-[860px] mx-auto animate-pulse">
            <Link
              href="/shelf"
              className="inline-flex items-center gap-1.5 text-xs text-paper-400 hover:text-paper-200 transition-colors mb-2 sm:mb-3"
            >
              <ArrowLeft size={13} /> The Shelf
            </Link>
            <SkeletonBar className="h-6 w-2/3 mb-2" />
            <SkeletonBar className="h-3 w-48" />
          </div>
        </div>
        <div className="max-w-[760px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
          <TextSkeleton lines={18} />
        </div>
      </main>
    );
  }

  if (error || !document_) {
    return (
      <main className="h-full flex flex-col items-center justify-center bg-ink-900 text-center px-6">
        <p className="font-serif text-xl text-paper-200 mb-2">This document can&apos;t be opened</p>
        <p className="text-sm text-paper-400 mb-4">{error ?? "It may have been deleted."}</p>
        <Link href="/shelf" className="text-sm text-brass-300 hover:underline">
          Back to the Shelf
        </Link>
      </main>
    );
  }

  let lastPageShown: number | null = null;

  return (
    <main className="h-full flex flex-col bg-ink-900 text-paper-200 overflow-hidden">
      {/* Header */}
      <div className="border-b border-ink-600 bg-ink-900/95 px-4 sm:px-6 py-3 sm:py-4">
        <div className="max-w-[860px] mx-auto">
          <Link
            href="/shelf"
            className="inline-flex items-center gap-1.5 text-xs text-paper-400 hover:text-paper-200 transition-colors mb-2 sm:mb-3"
          >
            <ArrowLeft size={13} /> The Shelf
          </Link>
          <div className="flex items-start gap-3">
            <div className="hidden sm:flex items-center justify-center h-10 w-10 rounded-lg bg-ink-700 text-paper-400 shrink-0">
              {document_.sourceUrl ? <Globe size={18} /> : <FileText size={18} />}
            </div>
            <div className="flex-1 min-w-0">
              <h1 className="font-serif text-xl sm:text-2xl text-paper-100 leading-tight break-words">{document_.name}</h1>
              <p className="mt-1 text-xs text-paper-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono uppercase">{document_.fileType}</span>
                <span>·</span>
                <span>{wordCount.toLocaleString()} words</span>
                <span>·</span>
                <span>{document_.chunkCount} passages</span>
                {original && (
                  <>
                    <span>·</span>
                    <span>{formatBytes(original.sizeBytes)} file</span>
                  </>
                )}
                <span>·</span>
                <span>added {relativeTime(document_.createdAt)}</span>
                {document_.sourceUrl && (
                  <>
                    <span>·</span>
                    <a
                      href={document_.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 hover:text-brass-300 transition-colors"
                    >
                      {hostnameOf(document_.sourceUrl)} <ExternalLink size={11} />
                    </a>
                  </>
                )}
              </p>
              {(document_.summary || document_.summaryTopics) && (
                <button
                  type="button"
                  onClick={() => setAboutOpen((o) => !o)}
                  aria-expanded={aboutOpen}
                  className="sm:hidden mt-2 inline-flex items-center gap-1 text-xs text-brass-300"
                >
                  {aboutOpen ? "Hide summary" : "Show summary"}
                  <ChevronDown size={12} className={cn("transition-transform", aboutOpen && "rotate-180")} />
                </button>
              )}
              {document_.summary && (
                <p className={cn("mt-3 text-sm text-paper-300 leading-relaxed max-w-prose", !aboutOpen && "hidden sm:block")}>
                  {document_.summary}
                </p>
              )}
              {document_.summaryTopics && (
                <div className={cn("mt-2 flex-wrap gap-1.5", aboutOpen ? "flex" : "hidden sm:flex")}>
                  {document_.summaryTopics.split(",").map((t) => t.trim()).filter(Boolean).map((t) => (
                    <span key={t} className="rounded-full border border-ink-600 px-2 py-0.5 text-[11px] text-paper-400">
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {original && (
              <a
                href={`/api/documents/${document_.id}/file?download=1`}
                aria-label="Download"
                className="shrink-0 flex items-center gap-1.5 rounded-lg border border-ink-600 px-2.5 sm:px-3 py-1.5 text-xs text-paper-300 hover:border-brass-400/60 hover:text-brass-300 transition-colors"
              >
                <Download size={13} /> <span className="hidden sm:inline">Download</span>
              </a>
            )}
          </div>

          {/* View switch + find */}
          <div className="mt-3 sm:mt-4 flex flex-wrap items-center gap-3">
            {isPdf && (
              <div className="flex items-center rounded-lg border border-ink-600 bg-ink-800 p-0.5">
                {(["original", "text"] as View[]).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setView(v)}
                    className={cn(
                      "text-xs px-3 py-1 rounded-md transition-colors",
                      view === v ? "bg-brass-400 text-ink-950" : "text-paper-400 hover:text-paper-200"
                    )}
                  >
                    {v === "original" ? "PDF" : "Text"}
                  </button>
                ))}
              </div>
            )}
            {view === "text" && segments.length > 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-ink-600 bg-ink-800 px-3 py-1.5 flex-1 min-w-[220px] max-w-sm focus-within:border-brass-400/60 transition-colors">
                <Search size={13} className="text-paper-400 shrink-0" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      step(e.shiftKey ? -1 : 1);
                    }
                    if (e.key === "Escape") setQuery("");
                  }}
                  placeholder="Find in document..."
                  className="bg-transparent text-sm text-paper-200 placeholder:text-paper-400 outline-none flex-1 min-w-0"
                />
                {matcher && (
                  <>
                    <span className="text-[11px] font-mono text-paper-400 shrink-0">
                      {matchCount ? `${matchIndex + 1}/${matchCount}` : "0/0"}
                    </span>
                    <button type="button" onClick={() => step(-1)} disabled={!matchCount} className="text-paper-400 hover:text-paper-200 disabled:opacity-30" aria-label="Previous match">
                      <ChevronUp size={14} />
                    </button>
                    <button type="button" onClick={() => step(1)} disabled={!matchCount} className="text-paper-400 hover:text-paper-200 disabled:opacity-30" aria-label="Next match">
                      <ChevronDown size={14} />
                    </button>
                    <button type="button" onClick={() => setQuery("")} className="text-paper-400 hover:text-paper-200" aria-label="Clear search">
                      <X size={13} />
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Body */}
      {view === "original" && isPdf ? (
        <iframe
          src={`/api/documents/${document_.id}/file`}
          title={document_.name}
          className="flex-1 w-full bg-ink-800 border-0"
        />
      ) : (
        <div className="flex-1 overflow-y-auto">
          <div ref={textRef} className="max-w-[760px] mx-auto px-4 sm:px-6 py-6 sm:py-8">
            {original?.mimeType.startsWith("image/") && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/documents/${document_.id}/file`}
                alt={document_.name}
                className="mb-6 w-full max-h-[70vh] object-contain rounded-lg border border-ink-600 bg-ink-800"
              />
            )}
            {!original && !document_.sourceUrl && segments.length > 0 && (
              <p className="mb-6 flex items-start gap-2 rounded-lg border border-ink-600 bg-ink-800/60 px-3 py-2 text-xs text-paper-400 leading-relaxed">
                <Info size={13} className="mt-0.5 shrink-0" />
                This document was added before original files were kept, so this is its text as the Reading Room
                indexed it: the words are all here, but layout, images and tables aren&apos;t.
              </p>
            )}
            {original && !isPdf && original.mimeType !== "text/plain" && original.mimeType !== "text/markdown" && original.mimeType !== "text/csv" && (
              <p className="mb-6 flex items-start gap-2 rounded-lg border border-ink-600 bg-ink-800/60 px-3 py-2 text-xs text-paper-400 leading-relaxed">
                <Info size={13} className="mt-0.5 shrink-0" />
                Browsers can&apos;t display this file type, so here is its text. Download it to see the original
                formatting.
              </p>
            )}

            {segments.length === 0 ? (
              <p className="text-sm text-paper-400 text-center py-16">
                {document_.status === "ready"
                  ? "This document has no text."
                  : document_.status === "failed"
                    ? `Processing failed${document_.error ? `: ${document_.error}` : "."}`
                    : "Still being processed: its text appears here once it's indexed."}
              </p>
            ) : (
              <article className="font-serif text-[17px] leading-[1.75] text-paper-200">
                {segments.map((segment) => {
                  const showPage =
                    hasPages && segment.pageStart !== null && segment.pageStart !== lastPageShown;
                  if (showPage) lastPageShown = segment.pageStart;
                  const focused = segment.chunkIndex === focusSegment;
                  return (
                    <Fragment key={segment.chunkIndex}>
                      {showPage && (
                        <div className="flex items-center gap-3 my-6 font-sans" aria-label={`Page ${segment.pageStart}`}>
                          <span className="text-[11px] font-mono uppercase tracking-wide text-paper-400">
                            Page {segment.pageStart}
                          </span>
                          <span className="flex-1 border-t border-ink-600" />
                        </div>
                      )}
                      <p
                        id={`chunk-${segment.chunkIndex}`}
                        className={cn(
                          "mb-4 whitespace-pre-wrap rounded-md transition-colors scroll-mt-24",
                          focused && "bg-brass-400/10 ring-1 ring-brass-400/50 -mx-3 px-3 py-2"
                        )}
                      >
                        {highlight(segment.text)}
                      </p>
                    </Fragment>
                  );
                })}
              </article>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
