"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, Check, Eye, GraduationCap, RotateCcw, X } from "lucide-react";
import type { ReviewCard } from "@/lib/daily/review";

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function readerHref(c: ReviewCard): string | null {
  if (!c.documentId) return null;
  const params = new URLSearchParams();
  if (typeof c.chunkIndex === "number") params.set("chunk", String(c.chunkIndex));
  const words = c.passage.split(/\s+/).filter(Boolean);
  const mid = Math.floor(words.length / 2);
  const near = words.slice(Math.max(0, mid - 4), mid + 4).join(" ");
  if (near) params.set("near", near);
  return `/shelf/${c.documentId}?${params}`;
}

/**
 * Passages from earlier extracts that are due for review (lib/daily/review.ts),
 * on the new-chat screen. One question at a time: think of the answer,
 * reveal it, and say whether you remembered.
 */
export function ReviewCards() {
  const [cards, setCards] = useState<ReviewCard[]>([]);
  const [due, setDue] = useState(0);
  const [open, setOpen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState({ got: 0, missed: 0 });

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/review?tz=${encodeURIComponent(tz())}`)
      .then((r) => r.json())
      .then((json) => {
        if (cancelled || !Array.isArray(json.cards)) return;
        setCards(json.cards);
        setDue(json.due ?? json.cards.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const reviewed = done.got + done.missed;
  if (due === 0 && reviewed === 0) return null;

  const card = cards[0];

  function answer(result: "got" | "missed") {
    if (!card) return;
    fetch("/api/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: card.id, result, tz: tz() }),
    }).catch(() => {});
    setDone((d) => ({ ...d, [result]: d[result] + 1 }));
    setCards((c) => c.slice(1));
    setDue((n) => Math.max(0, n - 1));
    setRevealed(false);
  }

  const header = (
    <p className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-brass-300">
      <GraduationCap size={14} aria-hidden />
      Review
    </p>
  );

  if (!open) {
    if (due === 0) return null;
    return (
      <button
        onClick={() => setOpen(true)}
        className="mt-4 w-full max-w-xl flex items-center justify-between gap-3 rounded-xl border border-ink-600 bg-ink-800/70 px-5 py-3 text-left hover:border-brass-400/50 transition-colors"
      >
        <span className="flex flex-col gap-1">
          {header}
          <span className="text-sm text-paper-200">
            {due} passage{due === 1 ? "" : "s"} from earlier extracts to recall
          </span>
        </span>
        <span className="text-xs text-ink-950 bg-brass-300 rounded-lg px-2.5 py-1.5 shrink-0">Start</span>
      </button>
    );
  }

  return (
    <section aria-label="Review" className="mt-4 w-full max-w-xl text-left rounded-xl border border-ink-600 bg-ink-800/70 px-5 py-4">
      <div className="flex items-center justify-between gap-3">
        {header}
        <div className="flex items-center gap-3">
          <span className="text-xs text-paper-400">
            {card ? `${due} left` : "Done"}
          </span>
          <button
            onClick={() => setOpen(false)}
            className="p-1 -mr-1 rounded text-paper-400 hover:text-paper-200 hover:bg-ink-700"
            aria-label="Close review"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {card ? (
        <>
          <p className="font-serif text-lg text-paper-100 mt-2 leading-snug">{card.question}</p>
          <p className="text-xs text-paper-400 mt-1 truncate" title={card.documentName}>
            {card.documentName}
          </p>

          {!revealed ? (
            <button
              onClick={() => setRevealed(true)}
              className="mt-4 flex items-center gap-1.5 text-sm text-paper-200 border border-ink-600 rounded-lg px-3 py-1.5 hover:border-brass-400/50 hover:bg-ink-700"
            >
              <Eye size={14} aria-hidden /> Show the answer
            </button>
          ) : (
            <>
              <p className="text-sm text-paper-200 mt-3 pl-3 border-l-2 border-brass-400/60 leading-relaxed">{card.answer}</p>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                {readerHref(card) ? (
                  <Link
                    href={readerHref(card)!}
                    className="flex items-center gap-1.5 text-xs text-paper-400 hover:text-paper-200"
                  >
                    <BookOpen size={13} aria-hidden /> Read the passage
                  </Link>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => answer("missed")}
                    className="flex items-center gap-1.5 text-xs text-paper-200 border border-ink-600 rounded-lg px-2.5 py-1.5 hover:border-rust-400/60 hover:bg-ink-700"
                    title="It comes back tomorrow"
                  >
                    <RotateCcw size={13} aria-hidden /> Didn&apos;t remember
                  </button>
                  <button
                    onClick={() => answer("got")}
                    className="flex items-center gap-1.5 text-xs text-ink-950 bg-brass-300 rounded-lg px-2.5 py-1.5 hover:bg-brass-400"
                    title="It comes back later each time"
                  >
                    <Check size={13} aria-hidden /> Remembered
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      ) : (
        <p className="text-sm text-paper-300 mt-2">
          All done for today: {done.got} remembered, {done.missed} to see again tomorrow.
        </p>
      )}
    </section>
  );
}
