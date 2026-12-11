"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, ChevronDown, MessageSquare, Sparkles, X } from "lucide-react";
import type { DailyExtract } from "@/lib/daily/extract";

const POLL_MS = 20_000;
const MAX_POLLS = 15;

/** The reader at the passage: its index, plus words from its middle in case it was re-split. */
function readerHref(e: DailyExtract): string | null {
  if (!e.documentId) return null;
  const params = new URLSearchParams();
  if (typeof e.chunkIndex === "number") params.set("chunk", String(e.chunkIndex));
  const words = e.passage.split(/\s+/).filter(Boolean);
  const mid = Math.floor(words.length / 2);
  const near = words.slice(Math.max(0, mid - 4), mid + 4).join(" ");
  if (near) params.set("near", near);
  return `/shelf/${e.documentId}?${params}`;
}

/**
 * Today's passage from the Shelf, explained, on the new-chat screen. Shows
 * nothing until it's ready (the model writes it in the background) and
 * after it's dismissed for the day.
 */
export function DailyExtractCard({ onAsk }: { onAsk: (question: string, documentId: string | null) => void }) {
  const [extract, setExtract] = useState<DailyExtract | null>(null);
  const [showPassage, setShowPassage] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

    async function load() {
      try {
        const res = await fetch(`/api/daily-extract?tz=${encodeURIComponent(tz)}`);
        const json = (await res.json()) as { extract: DailyExtract | null; status: string };
        if (cancelled) return;
        if (json.extract) setExtract(json.extract);
        else if (json.status === "pending" && ++polls <= MAX_POLLS) timer = setTimeout(load, POLL_MS);
      } catch {
        // best-effort: no card
      }
    }
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  if (!extract) return null;

  function dismiss() {
    const day = extract!.day;
    setExtract(null);
    fetch("/api/daily-extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ day }),
    }).catch(() => {});
  }

  const href = readerHref(extract);
  const ask = extract.question ?? `Tell me more about "${extract.title}" in ${extract.documentName}.`;

  return (
    <section
      aria-label="Today's extract"
      className="mt-8 w-full max-w-xl text-left rounded-xl border border-ink-600 bg-ink-800/70 px-5 py-4"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-brass-300">
          <Sparkles size={13} aria-hidden />
          Today&apos;s extract
        </p>
        <button
          onClick={dismiss}
          className="p-1 -mr-1 rounded text-paper-400 hover:text-paper-200 hover:bg-ink-700"
          aria-label="Hide today's extract"
          title="Hide until tomorrow"
        >
          <X size={15} />
        </button>
      </div>

      <h3 className="font-serif text-xl text-paper-100 mt-2 leading-snug">{extract.title}</h3>
      <p className="text-sm text-paper-300 mt-2 leading-relaxed">{extract.explanation}</p>
      {extract.question && (
        <p className="text-sm text-paper-200 mt-3 pl-3 border-l-2 border-brass-400/60 italic leading-relaxed">
          {extract.question}
        </p>
      )}

      <button
        onClick={() => setShowPassage((v) => !v)}
        aria-expanded={showPassage}
        className="mt-3 flex items-center gap-1 text-xs text-paper-400 hover:text-paper-200"
      >
        <ChevronDown size={13} className={`transition-transform ${showPassage ? "rotate-180" : ""}`} aria-hidden />
        {showPassage ? "Hide the passage" : "Show the passage"}
      </button>
      {showPassage && (
        <blockquote className="mt-2 max-h-56 overflow-y-auto whitespace-pre-line rounded-lg bg-ink-900/70 px-4 py-3 font-serif text-sm text-paper-300 leading-relaxed">
          {extract.passage}
        </blockquote>
      )}

      {extract.reviewLater && (
        <p className="mt-3 text-xs text-paper-400">This passage comes back tomorrow as a review question.</p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-xs text-paper-400 min-w-0 truncate" title={extract.documentName}>
          {extract.documentName}
          {extract.section ? ` · ${extract.section}` : ""}
        </p>
        <div className="flex items-center gap-2 shrink-0">
          {href && (
            <Link
              href={href}
              className="flex items-center gap-1.5 text-xs text-paper-300 border border-ink-600 rounded-lg px-2.5 py-1.5 hover:border-brass-400/50 hover:bg-ink-700"
            >
              <BookOpen size={13} aria-hidden />
              Read in document
            </Link>
          )}
          <button
            onClick={() => onAsk(ask, extract.documentId)}
            className="flex items-center gap-1.5 text-xs text-ink-950 bg-brass-300 rounded-lg px-2.5 py-1.5 hover:bg-brass-400"
          >
            <MessageSquare size={13} aria-hidden />
            Ask about this
          </button>
        </div>
      </div>
    </section>
  );
}
