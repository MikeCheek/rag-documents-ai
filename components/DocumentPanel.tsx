"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BookOpen, ExternalLink, FileText, Loader2, X } from "lucide-react";
import type { DocumentRecord, Source } from "@/types";
import { findFocusSegment, passageRanges, type PassageRange } from "@/lib/rag/document-text";
import { cn, formatPages } from "@/lib/utils";
import { PassageList, readerLink } from "./PassageList";

type Segment = { chunkIndex: number; text: string; pageStart: number | null; pageEnd: number | null };
type DocumentContent = {
  document: DocumentRecord;
  original: { fileName: string; mimeType: string; sizeBytes: number } | null;
  segments: Segment[];
};
type Tab = "document" | "passages" | "pdf";

// Documents already opened in this tab, so moving between citations of one
// document doesn't load it again. A failed load is dropped and retried.
const contentCache = new Map<string, Promise<DocumentContent>>();
function loadContent(id: string): Promise<DocumentContent> {
  let pending = contentCache.get(id);
  if (!pending) {
    pending = fetch(`/api/documents/${encodeURIComponent(id)}/content`).then(async (res) => {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Couldn't load this document.");
      return json as DocumentContent;
    });
    pending.catch(() => contentCache.delete(id));
    contentCache.set(id, pending);
  }
  return pending;
}

const WIDTH_KEY = "rr.documentPanelWidth";
const MIN_WIDTH = 340;
const DEFAULT_WIDTH = 480;

/** The panel's width on wide screens: dragged by its left edge, remembered. */
function usePanelWidth() {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const saved = Number(window.localStorage.getItem(WIDTH_KEY));
    if (saved >= MIN_WIDTH) setWidth(saved);
  }, []);
  const startDrag = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().width;
    const max = () => Math.max(MIN_WIDTH, Math.floor(window.innerWidth * 0.6));
    let latest = startWidth;
    const move = (ev: PointerEvent) => {
      latest = Math.min(max(), Math.max(MIN_WIDTH, startWidth + (startX - ev.clientX)));
      setWidth(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.localStorage.setItem(WIDTH_KEY, String(Math.round(latest)));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }, []);
  const nudge = useCallback((delta: number) => {
    setWidth((w) => {
      const next = Math.min(Math.max(MIN_WIDTH, Math.floor(window.innerWidth * 0.6)), Math.max(MIN_WIDTH, w + delta));
      window.localStorage.setItem(WIDTH_KEY, String(next));
      return next;
    });
  }, []);
  return { width, startDrag, nudge };
}

/**
 * The right-hand panel for an answer's sources: the cited document with
 * the selected passage highlighted in its text, the list of passages, and
 * for a PDF the original page. Clicking a citation number in the answer,
 * or a number at the top, moves to that passage.
 */
export function DocumentPanel({
  sources,
  rerankMethod,
  activeIndex,
  onSelect,
  onClose,
}: {
  sources: Source[];
  rerankMethod?: string | null;
  activeIndex: number | null;
  onSelect: (index: number) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("document");
  const { width, startDrag, nudge } = usePanelWidth();
  const index = activeIndex !== null && activeIndex < sources.length ? activeIndex : 0;
  const source = sources[index];

  const [content, setContent] = useState<DocumentContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadContent(source.documentId)
      .then((c) => !cancelled && setContent(c))
      .catch((err) => {
        if (cancelled) return;
        setContent(null);
        setError(err instanceof Error ? err.message : "Couldn't load this document.");
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [source]);

  // Clicking a citation in the answer shows it in the document.
  useEffect(() => {
    if (activeIndex !== null) setTab((t) => (t === "passages" ? "document" : t));
  }, [activeIndex]);

  const shown = content && source && content.document.id === source.documentId ? content : null;
  const segments = useMemo(() => shown?.segments ?? [], [shown]);
  const focus = useMemo(() => {
    if (!source || segments.length === 0) return null;
    const words = source.content.split(/\s+/).filter(Boolean);
    const mid = Math.floor(words.length / 2);
    const near = words.slice(Math.max(0, mid - 4), mid + 4).join(" ");
    return findFocusSegment(segments, source.chunkIndex ?? null, near);
  }, [segments, source]);
  const ranges = useMemo(
    () => (source ? passageRanges(segments, focus, source.content) : []),
    [focus, segments, source]
  );

  const textRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tab !== "document" || ranges.length === 0) return;
    requestAnimationFrame(() =>
      textRef.current?.querySelector("[data-passage]")?.scrollIntoView({ block: "center", behavior: "smooth" })
    );
  }, [ranges, tab]);

  if (!source) return null;
  const isPdf = shown?.original?.mimeType === "application/pdf";
  const page = source.pageStart ?? null;
  const pages = formatPages(source.pageStart, source.pageEnd);
  // The PDF tab only exists for a PDF: another document shows its text.
  const view: Tab = tab === "pdf" && shown && !isPdf ? "document" : tab;

  return (
    <aside
      className="fixed inset-0 z-40 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:static md:inset-auto md:z-auto md:p-0 md:w-[var(--panel-width)] md:max-w-[60vw] shrink-0 md:border-l border-ink-600 bg-ink-850 flex flex-col animate-slidein md:relative"
      style={{ ["--panel-width" as string]: `${width}px` }}
      aria-label="Sources"
    >
      {/* Drag the left edge to resize; arrow keys work too. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the sources panel"
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        onPointerDown={startDrag}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") nudge(32);
          if (e.key === "ArrowRight") nudge(-32);
        }}
        className="hidden md:block absolute left-0 top-0 bottom-0 w-1.5 -ml-0.5 cursor-col-resize hover:bg-brass-400/40 focus-visible:bg-brass-400/60 outline-none z-10"
      />

      <div className="px-4 pt-3 pb-2 border-b border-ink-600">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center rounded-lg border border-ink-600 bg-ink-800 p-0.5" role="tablist">
            {(["document", "passages", ...(isPdf ? ["pdf" as const] : [])] as Tab[]).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={view === t}
                onClick={() => setTab(t)}
                className={cn(
                  "text-xs px-3 py-1 rounded-md transition-colors",
                  view === t ? "bg-brass-400 text-ink-950" : "text-paper-400 hover:text-paper-200"
                )}
              >
                {t === "document" ? "Document" : t === "passages" ? `Passages (${sources.length})` : "PDF"}
              </button>
            ))}
          </div>
          <button
            onClick={onClose}
            className="text-paper-400 hover:text-paper-200 transition-colors p-2 -mr-2 md:p-1 md:-mr-1"
            aria-label="Close sources panel"
          >
            <X size={18} />
          </button>
        </div>

        {view !== "passages" && (
          <>
            <div className="mt-2.5 flex flex-wrap gap-1" aria-label="Cited passages">
              {sources.map((s, i) => (
                <button
                  key={s.chunkId}
                  type="button"
                  onClick={() => onSelect(i)}
                  aria-pressed={i === index}
                  title={`${s.documentName}${formatPages(s.pageStart, s.pageEnd) ? `, ${formatPages(s.pageStart, s.pageEnd)}` : ""}`}
                  className={cn(
                    "h-6 min-w-6 px-1.5 rounded-full border text-[11px] font-mono transition-colors",
                    i === index
                      ? "border-brass-400 bg-brass-400 text-ink-950"
                      : s.documentId === source.documentId
                        ? "border-brass-400/60 text-brass-300 hover:bg-ink-700"
                        : "border-ink-600 text-paper-400 hover:text-paper-200 hover:bg-ink-700"
                  )}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2 min-w-0">
              <FileText size={14} className="text-paper-400 shrink-0" />
              <p className="text-sm font-medium text-paper-200 truncate flex-1" title={source.documentName}>
                {source.documentName}
              </p>
              {pages && <span className="text-[11px] font-mono text-paper-400 shrink-0">{pages}</span>}
              <Link
                href={readerLink(source)}
                target="_blank"
                className="shrink-0 inline-flex items-center gap-1 text-xs text-paper-400 hover:text-brass-300 transition-colors"
                title="Open the full reader in a new tab"
              >
                <BookOpen size={12} /> Reader
              </Link>
            </div>
          </>
        )}
      </div>

      {view === "passages" ? (
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <PassageList
            sources={sources}
            rerankMethod={rerankMethod}
            activeIndex={index}
            onShow={(i) => {
              onSelect(i);
              setTab("document");
            }}
          />
        </div>
      ) : view === "pdf" && shown ? (
        <div className="flex-1 flex flex-col min-h-0">
          <p className="px-4 py-1.5 text-[11px] text-paper-400 border-b border-ink-600">
            {page ? `Opened at page ${page}. ` : ""}The PDF can&apos;t highlight the passage: the Document tab does.
          </p>
          <iframe
            key={`${shown.document.id}-${page ?? 1}`}
            src={`/api/documents/${shown.document.id}/file${page ? `#page=${page}` : ""}`}
            title={shown.document.name}
            className="flex-1 w-full bg-ink-800 border-0"
          />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto" ref={textRef}>
          {loading && !shown ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-paper-400">
              <Loader2 size={14} className="animate-spin" /> Opening the document…
            </div>
          ) : error ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm text-paper-300 mb-1">The document can&apos;t be shown</p>
              <p className="text-xs text-paper-400">{error}</p>
              <p className="mt-4 text-left text-sm text-paper-300 leading-relaxed rounded-md border border-ink-600 bg-ink-800 p-3">
                {source.content}
              </p>
            </div>
          ) : shown && segments.length === 0 ? (
            <p className="px-5 py-16 text-center text-sm text-paper-400">
              {shown.document.status === "ready" ? "This document has no text." : "Still being processed: its text appears once it's indexed."}
            </p>
          ) : shown ? (
            <DocumentText segments={segments} ranges={ranges} />
          ) : null}
        </div>
      )}
      {view === "document" && shown?.document.sourceUrl && (
        <a
          href={shown.document.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="px-4 py-2 border-t border-ink-600 text-[11px] text-paper-400 hover:text-brass-300 inline-flex items-center gap-1 truncate"
        >
          <ExternalLink size={11} /> {shown.document.sourceUrl}
        </a>
      )}
    </aside>
  );
}

/** The document's text, with page markers and the cited passage marked. */
function DocumentText({ segments, ranges }: { segments: Segment[]; ranges: PassageRange[] }) {
  const hasPages = segments.some((s) => s.pageStart !== null);
  let lastPage: number | null = null;
  let firstMark = true;
  return (
    <article className="px-5 py-5 font-serif text-[15px] leading-[1.7] text-paper-300">
      {segments.map((segment) => {
        const showPage = hasPages && segment.pageStart !== null && segment.pageStart !== lastPage;
        if (showPage) lastPage = segment.pageStart;
        const range = ranges.find((r) => r.chunkIndex === segment.chunkIndex);
        let body: React.ReactNode = segment.text;
        if (range) {
          const marked = (
            <mark
              {...(firstMark ? { "data-passage": "" } : {})}
              className="bg-brass-400/20 text-paper-100 rounded-sm box-decoration-clone px-0.5 ring-1 ring-brass-400/40"
            >
              {segment.text.slice(range.start, range.end)}
            </mark>
          );
          firstMark = false;
          body = (
            <>
              {segment.text.slice(0, range.start)}
              {marked}
              {segment.text.slice(range.end)}
            </>
          );
        }
        return (
          <Fragment key={segment.chunkIndex}>
            {showPage && (
              <div className="flex items-center gap-3 my-5 font-sans" aria-label={`Page ${segment.pageStart}`}>
                <span className="text-[10px] font-mono uppercase tracking-wide text-paper-400">Page {segment.pageStart}</span>
                <span className="flex-1 border-t border-ink-600" />
              </div>
            )}
            <p className="mb-3.5 whitespace-pre-wrap">{body}</p>
          </Fragment>
        );
      })}
    </article>
  );
}
