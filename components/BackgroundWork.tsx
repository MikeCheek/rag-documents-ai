"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, PauseCircle } from "lucide-react";
import type { BackgroundWork as Work } from "@/app/api/jobs/route";
import { cn } from "@/lib/utils";

const LABEL: Record<string, { active: string; noun: [string, string] }> = {
  ingest: { active: "Indexing", noun: ["document", "documents"] },
  reembed: { active: "Re-indexing", noun: ["document", "documents"] },
  summarize: { active: "Summarizing", noun: ["document", "documents"] },
  contextualize: { active: "Improving search for", noun: ["document", "documents"] },
  rechunk: { active: "Re-splitting", noun: ["document", "documents"] },
};

function describe(type: string, n: number) {
  const label = LABEL[type] ?? { active: type, noun: ["job", "jobs"] };
  return `${label.active} ${n} ${n === 1 ? label.noun[0] : label.noun[1]}`;
}

function since(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)} min`;
}

/**
 * What the background worker is doing (indexing, re-indexing, summaries),
 * in the top bar: hidden when there's nothing, a pill with a count while
 * work is queued, and the details on click. Polls every 5 s while busy,
 * every 30 s otherwise.
 */
export function BackgroundWork() {
  const [work, setWork] = useState<Work | null>(null);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const busy = !!work && work.groups.length > 0;

  useEffect(() => {
    let stopped = false;
    const load = () =>
      fetch("/api/jobs")
        .then((r) => (r.ok ? r.json() : null))
        .then((json: Work | null) => !stopped && json && Array.isArray(json.groups) && setWork(json))
        .catch(() => {});
    load();
    const timer = setInterval(load, busy ? 5_000 : 30_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [busy]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !rootRef.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const modelProblem = work?.localModel ?? null;
  if (!work || (!busy && work.failedRecently === 0 && !modelProblem)) return null;

  const total = work.groups.reduce((n, g) => n + g.pending, 0);
  const waiting = work.groups.reduce((n, g) => n + g.waitingForModel, 0);
  const paused = busy && waiting === total;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="Background work"
        className={cn(
          "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
          modelProblem
            ? "border-rust-500/50 text-rust-400"
            : busy
            ? paused
              ? "border-rust-500/50 text-rust-400"
              : "border-teal-500/40 text-teal-400"
            : "border-brass-400/40 text-brass-300"
        )}
      >
        {modelProblem ? (
          <AlertTriangle size={13} />
        ) : busy ? (
          paused ? <PauseCircle size={13} /> : <Loader2 size={13} className="animate-spin" />
        ) : (
          <AlertTriangle size={13} />
        )}
        <span className="hidden md:inline">
          {modelProblem
            ? "Local model not responding"
            : busy
            ? work.groups.length === 1
              ? describe(work.groups[0].type, total)
              : `${total} background jobs`
            : `${work.failedRecently} failed`}
        </span>
        <span className="md:hidden font-mono">{modelProblem ? "!" : busy ? total : work.failedRecently}</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-80 rounded-xl border border-ink-600 bg-ink-850 p-3 shadow-xl z-40 text-xs">
          {modelProblem && (
            <div className="mb-3 pb-3 border-b border-ink-600">
              <p className="text-rust-400 text-sm mb-1">Local model not responding</p>
              <p className="text-paper-300 leading-relaxed">{modelProblem.message}</p>
            </div>
          )}
          <p className="text-paper-200 text-sm mb-2">Background work</p>
          {work.groups.length === 0 && <p className="text-paper-400">Nothing running.</p>}
          <ul className="flex flex-col gap-2.5">
            {work.groups.map((g) => (
              <li key={g.type}>
                <p className="text-paper-200">{describe(g.type, g.pending)}</p>
                {g.current && (
                  <p className="text-paper-400 truncate" title={g.current.documentName}>
                    Now: {g.current.documentName} ({since(g.current.startedAt)})
                  </p>
                )}
                {g.waitingForModel > 0 && (
                  <p className="text-rust-400">
                    {g.waitingForModel} waiting for the model: start it (or check the model server) and they carry on.
                  </p>
                )}
              </li>
            ))}
          </ul>
          {work.imagesPending > 0 && (
            <p className="mt-2.5 pt-2.5 border-t border-ink-600 text-paper-400 leading-relaxed">
              {work.imagesPending} document image{work.imagesPending === 1 ? "" : "s"} waiting to be described by the
              local vision model. That happens after 10 minutes without using the app.
            </p>
          )}
          {work.failedRecently > 0 && (
            <p className="mt-2.5 pt-2.5 border-t border-ink-600 text-brass-300">
              {work.failedRecently} job{work.failedRecently === 1 ? "" : "s"} failed in the last day: see the Shelf for
              details and retry.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
