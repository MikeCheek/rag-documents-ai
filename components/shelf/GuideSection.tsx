"use client";

import { useEffect, useState } from "react";
import { ChevronRight, Lock, LifeBuoy } from "lucide-react";
import type { DocumentRecord } from "@/types";
import { DocumentTile } from "./DocumentTile";
import { cn } from "@/lib/utils";

const OPEN_KEY = "shelf.guideOpen";

/**
 * The app's own guide (lib/docs/guide.ts), at the bottom of the Shelf and
 * collapsed by default. Its documents always stay: no delete or rename.
 */
export function GuideSection({ docs, onRetry }: { docs: DocumentRecord[]; onRetry?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(localStorage.getItem(OPEN_KEY) === "1");
  }, []);
  function toggle() {
    setOpen((o) => {
      localStorage.setItem(OPEN_KEY, o ? "0" : "1");
      return !o;
    });
  }

  const ready = docs.filter((d) => d.status === "ready").length;
  const pending = docs.length - ready;

  return (
    <section className="mt-12 border-t border-ink-700 pt-6" aria-labelledby="guide-heading">
      <button
        onClick={toggle}
        aria-expanded={open}
        aria-controls="guide-docs"
        className="w-full flex items-center gap-3 rounded-lg border border-ink-600 bg-ink-850 px-4 py-3 text-left hover:border-ink-500 transition-colors"
      >
        <span className="flex items-center justify-center h-8 w-8 rounded-lg bg-brass-400/10 text-brass-300 shrink-0">
          <LifeBuoy size={16} />
        </span>
        <span className="flex-1 min-w-0">
          <span id="guide-heading" className="flex items-center gap-2 text-sm text-paper-100 font-medium">
            App guide
            <span className="text-xs font-normal text-paper-400">
              {docs.length} document{docs.length === 1 ? "" : "s"}
              {pending > 0 && `, ${pending} indexing`}
            </span>
          </span>
          <span className="block text-xs text-paper-400 mt-0.5">
            How the Reading Room works. Ask the chat about any part of the app and it answers from these.
          </span>
        </span>
        <span className="hidden sm:flex items-center gap-1 text-[11px] text-paper-400 shrink-0" title="These can't be deleted or renamed">
          <Lock size={11} /> Always on the Shelf
        </span>
        <ChevronRight size={16} className={cn("text-paper-400 shrink-0 transition-transform", open && "rotate-90")} />
      </button>

      {open && (
        <div id="guide-docs" className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {docs.map((doc) => (
            <DocumentTile key={doc.id} doc={doc} onRetry={onRetry} />
          ))}
        </div>
      )}
    </section>
  );
}
