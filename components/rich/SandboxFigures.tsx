"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { AgentStep } from "@/types";

/** Figures from the agent's run_python calls, under the answer, numbered in order. */
export function SandboxFigures({ steps }: { steps: AgentStep[] }) {
  const figures = steps.flatMap((s) => (s.type === "tool_result" && s.figures ? s.figures : []));
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (figures.length === 0) return null;
  return (
    <>
      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        {figures.map((png, i) => (
          <figure key={i} className="rounded-lg border border-ink-600 bg-paper-100 overflow-hidden">
            <button onClick={() => setOpen(i)} className="block w-full" aria-label={`Enlarge figure ${i + 1}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`data:image/png;base64,${png}`} alt={`Figure ${i + 1}`} className="w-full h-auto" />
            </button>
            <figcaption className="px-3 py-1.5 text-[11px] text-ink-700 bg-paper-200 border-t border-paper-300">
              Figure {i + 1} · drawn by Python
            </figcaption>
          </figure>
        ))}
      </div>
      {open !== null && (
        <div
          className="fixed inset-0 z-50 bg-ink-950/90 backdrop-blur-sm flex flex-col"
          role="dialog"
          aria-modal="true"
          aria-label={`Figure ${open + 1}`}
          onClick={() => setOpen(null)}
        >
          <div className="flex justify-end p-3">
            <button
              onClick={() => setOpen(null)}
              className="flex items-center gap-1 rounded border border-ink-600 bg-ink-900 px-2 py-1 text-xs text-paper-300 hover:text-paper-100"
            >
              <X size={13} /> Close
            </button>
          </div>
          <div className="flex-1 overflow-auto px-4 pb-6 flex items-start justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`data:image/png;base64,${figures[open]}`}
              alt={`Figure ${open + 1}`}
              className="max-w-full h-auto rounded-lg bg-paper-100"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}
    </>
  );
}
