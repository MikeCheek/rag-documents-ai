"use client";

import { useState } from "react";
import { BookmarkPlus, Check, ExternalLink, FileText, Globe, Loader2, X } from "lucide-react";
import type { WebSource } from "@/types";
import { cn } from "@/lib/utils";

export type AddToShelfResult = { ok: true; alreadyOnShelf: boolean } | { ok: false; error: string };

type AddState = { status: "adding" } | { status: "added" } | { status: "error"; error: string };

const COLLAPSED_COUNT = 4;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The web pages an agent answer used, under the answer. Pages the agent
 * actually read come first. Each can be added to the Shelf, and after a
 * finished answer that read pages, a prompt offers to add them all.
 */
export function WebSources({
  sources,
  streaming,
  isOnShelf,
  onAddToShelf,
}: {
  sources: WebSource[];
  streaming?: boolean;
  isOnShelf: (url: string) => boolean;
  onAddToShelf: (source: WebSource) => Promise<AddToShelfResult>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [states, setStates] = useState<Record<string, AddState>>({});
  const [promptDismissed, setPromptDismissed] = useState(false);
  const [addingAll, setAddingAll] = useState(false);

  if (sources.length === 0) return null;

  const ordered = [...sources].sort((a, b) => Number(!!b.read) - Number(!!a.read));
  const shown = expanded ? ordered : ordered.slice(0, COLLAPSED_COUNT);
  const hidden = ordered.length - shown.length;

  // A result counts as on the Shelf when its page or its PDF is.
  const onShelf = (source: WebSource) =>
    isOnShelf(source.url) || (!!source.pdfUrl && isOnShelf(source.pdfUrl)) || states[source.url]?.status === "added";
  const readNotOnShelf = ordered.filter((s) => s.read && !onShelf(s));
  const showPrompt = !streaming && !promptDismissed && readNotOnShelf.length > 0;

  async function add(source: WebSource) {
    setStates((prev) => ({ ...prev, [source.url]: { status: "adding" } }));
    const result = await onAddToShelf(source);
    setStates((prev) => ({
      ...prev,
      [source.url]: result.ok ? { status: "added" } : { status: "error", error: result.error },
    }));
  }

  async function addAllRead() {
    setAddingAll(true);
    // One at a time: each is a download plus extraction on the server.
    for (const source of readNotOnShelf) await add(source);
    setAddingAll(false);
  }

  return (
    <div className="mt-4">
      <div className="flex items-center gap-1.5 mb-1.5 text-xs text-paper-400">
        <Globe size={12} />
        <span>From the web</span>
        <span className="text-paper-400/60">· {sources.length}</span>
      </div>

      {showPrompt && (
        <div className="mb-2 flex items-center gap-3 rounded-lg border border-brass-400/40 bg-brass-400/5 px-3 py-2">
          <BookmarkPlus size={15} className="text-brass-300 shrink-0" />
          <p className="flex-1 text-xs text-paper-300 leading-snug">
            The agent read {readNotOnShelf.length === 1 ? "a page" : `${readNotOnShelf.length} pages`} for this
            answer. Add {readNotOnShelf.length === 1 ? "it" : "them"} to your Shelf to ask about{" "}
            {readNotOnShelf.length === 1 ? "it" : "them"} later?
            {readNotOnShelf.some((s) => s.pdfUrl) && " Where a page has a PDF, the PDF is added."}
          </p>
          <button
            type="button"
            onClick={addAllRead}
            disabled={addingAll}
            className="shrink-0 flex items-center gap-1.5 rounded-full bg-brass-400 px-3 py-1 text-xs font-medium text-ink-950 hover:bg-brass-300 disabled:opacity-60 transition-colors"
          >
            {addingAll && <Loader2 size={12} className="animate-spin" />}
            {readNotOnShelf.length === 1 ? "Add to shelf" : `Add ${readNotOnShelf.length} to shelf`}
          </button>
          <button
            type="button"
            onClick={() => setPromptDismissed(true)}
            className="shrink-0 rounded-full p-1 text-paper-400 hover:text-paper-200 hover:bg-ink-700 transition-colors"
            aria-label="Not now"
            title="Not now"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <ul className="rounded-lg border border-ink-600 divide-y divide-ink-700/70 overflow-hidden">
        {shown.map((source) => {
          const state = states[source.url];
          const added = onShelf(source);
          const hasPdf = !!source.pdfUrl;
          return (
            <li key={source.url} className="flex items-center gap-3 px-3 py-2 bg-ink-800/40 hover:bg-ink-800 transition-colors">
              <span className="flex items-center justify-center h-6 w-6 rounded-md bg-ink-700 text-[11px] font-mono uppercase text-paper-300 shrink-0">
                {hostOf(source.url).charAt(0)}
              </span>
              <div className="flex-1 min-w-0">
                <a
                  href={source.url}
                  target="_blank"
                  rel="noreferrer"
                  className="group/link flex items-center gap-1 text-sm text-paper-200 hover:text-brass-300 transition-colors"
                  title={source.snippet || source.title}
                >
                  <span className="truncate">{source.title || hostOf(source.url)}</span>
                  <ExternalLink size={11} className="shrink-0 opacity-0 group-hover/link:opacity-100 transition-opacity" />
                </a>
                <p className="flex items-center gap-1.5 text-[11px] text-paper-400 truncate">
                  <span className="truncate">{source.siteName || hostOf(source.url)}</span>
                  {source.read && (
                    <span className="shrink-0 rounded-full border border-teal-500/50 px-1.5 text-[10px] text-teal-400">
                      read
                    </span>
                  )}
                  {hasPdf && (
                    <a
                      href={source.pdfUrl!}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 flex items-center gap-0.5 rounded-full border border-rust-400/50 px-1.5 text-[10px] font-medium text-rust-400 hover:bg-rust-400/10 transition-colors"
                      title={`Open the PDF: ${source.pdfUrl}`}
                    >
                      <FileText size={9} />
                      PDF
                    </a>
                  )}
                  {state?.status === "error" && (
                    <span className="truncate text-rust-400" title={state.error}>
                      · {state.error}
                    </span>
                  )}
                </p>
              </div>
              {added ? (
                <span className="shrink-0 flex items-center gap-1 text-xs text-teal-400">
                  <Check size={13} />
                  <span className="hidden sm:inline">On shelf</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => add(source)}
                  disabled={state?.status === "adding"}
                  className={cn(
                    "shrink-0 flex items-center gap-1 rounded-full border px-2.5 py-1.5 sm:py-0.5 text-xs transition-colors",
                    "border-ink-600 text-paper-300 hover:border-brass-400/60 hover:text-brass-300",
                    "disabled:opacity-60 disabled:cursor-wait"
                  )}
                  aria-label={hasPdf ? "Add PDF to shelf" : "Add to shelf"}
                  title={
                    hasPdf
                      ? "Download the PDF and add it to your Shelf"
                      : "Download this page and add it to your Shelf"
                  }
                >
                  {state?.status === "adding" ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <BookmarkPlus size={12} />
                  )}
                  {/* Phones: just the icon (and "PDF" when it adds one), so the title has room. */}
                  <span className={cn(state?.status !== "error" && "hidden sm:inline")}>
                    {state?.status === "error" ? "Retry" : hasPdf ? "Add PDF to shelf" : "Add to shelf"}
                  </span>
                  {hasPdf && state?.status !== "error" && <span className="sm:hidden">PDF</span>}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="mt-1.5 text-xs text-paper-400 hover:text-paper-200 transition-colors"
        >
          Show {hidden} more
        </button>
      )}
    </div>
  );
}
