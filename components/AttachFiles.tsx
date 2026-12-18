"use client";

// Files attached to a chat question besides images: PDFs, Word and Excel
// files, text, code, data. They're stored and read on the server as soon
// as they're attached (app/api/attachments); the question sends their ids
// (lib/rag/attachments.ts). Each can also be added to the Shelf.

import { Check, FileCode2, FileSpreadsheet, FileText, Library, Loader2, X } from "lucide-react";
import type { DocumentRecord, SentFile } from "@/types";
import { cn, formatBytes } from "@/lib/utils";

export type PendingFile = {
  id: string;
  file: File;
  status: "reading" | "ready" | "error";
  /** The stored file (chat_attachments). */
  attachmentId?: string;
  chars?: number;
  error?: string;
  shelf: "no" | "adding" | "added" | "failed";
  shelfError?: string;
  documentId?: string;
};

export const MAX_FILES = 5;

/** What the file picker offers: images, documents, text and code. */
export const ATTACH_ACCEPT = [
  "image/png", "image/jpeg", "image/webp",
  ".pdf", ".docx", ".xlsx", ".txt", ".md", ".markdown", ".csv", ".tsv", ".log", ".json", ".jsonl", ".yaml", ".yml",
  ".toml", ".ini", ".xml", ".html", ".css", ".py", ".ipynb", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".java", ".kt",
  ".c", ".h", ".cpp", ".hpp", ".cs", ".go", ".rs", ".rb", ".php", ".swift", ".r", ".jl", ".lua", ".sql", ".sh",
  ".ps1", ".bat", ".tex", ".rst", ".vue", ".svelte",
].join(",");

const CODE_EXT = /\.(py|ipynb|js|mjs|ts|tsx|jsx|java|kt|c|h|cpp|hpp|cs|go|rs|rb|php|swift|r|jl|lua|sql|sh|ps1|bat|json|jsonl|ya?ml|toml|ini|xml|html|css|vue|svelte)$/i;
const SHEET_EXT = /\.(xlsx|csv|tsv)$/i;

export function isImageFile(file: File): boolean {
  return ["image/png", "image/jpeg", "image/webp"].includes(file.type);
}

function iconFor(name: string) {
  if (SHEET_EXT.test(name)) return FileSpreadsheet;
  if (CODE_EXT.test(name)) return FileCode2;
  return FileText;
}

/** Stores the file on the server and reads its text there. */
export async function readAttachment(file: File): Promise<{ id: string; chars: number } | { error: string }> {
  const form = new FormData();
  form.append("file", file);
  try {
    const res = await fetch("/api/attachments", { method: "POST", body: form });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { error: json.error ?? `The file couldn't be read (HTTP ${res.status}).` };
    return { id: json.id, chars: json.chars };
  } catch {
    return { error: "The file couldn't be sent to the server." };
  }
}

/**
 * Adds the file to the Shelf through the normal upload (app/api/upload),
 * which also runs OCR, embeddings and the summary in the background.
 */
export async function addFileToShelf(
  file: File,
  onDocument?: (doc: DocumentRecord) => void
): Promise<{ documentId: string } | { error: string }> {
  const form = new FormData();
  form.append("files", file);
  let documentId: string | null = null;
  let error: string | null = null;
  try {
    const res = await fetch("/api/upload", { method: "POST", body: form });
    if (!res.body) return { error: "No response from the server." };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === "document") {
          documentId = event.document.id;
          onDocument?.(event.document);
          if (event.document.status === "failed") error = event.document.error ?? "The Shelf couldn't read this file.";
        } else if (event.type === "error") {
          error = event.message;
        }
      }
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Upload failed." };
  }
  if (error) return { error };
  return documentId ? { documentId } : { error: "The Shelf didn't take this file." };
}

/** A file waiting in the composer: reading, ready or failed, with Add to Shelf. */
export function PendingFileChip({
  item,
  onRemove,
  onAddToShelf,
}: {
  item: PendingFile;
  onRemove: () => void;
  onAddToShelf: () => void;
}) {
  const Icon = iconFor(item.file.name);
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-xl border bg-ink-900/60 py-1 pl-1.5 pr-1 max-w-full min-w-0",
        item.status === "error" ? "border-rust-500/50" : "border-ink-600"
      )}
    >
      <span className="flex items-center justify-center h-8 w-8 rounded-lg bg-ink-700 text-paper-400 shrink-0">
        {item.status === "reading" ? <Loader2 size={14} className="animate-spin" /> : <Icon size={15} />}
      </span>
      <span className="min-w-0 flex flex-col">
        <span className="text-xs text-paper-200 truncate max-w-[180px]" title={item.file.name}>{item.file.name}</span>
        <span className={cn("text-[10px] truncate max-w-[200px]", item.status === "error" ? "text-rust-300" : "text-paper-400")}
          title={item.error ?? item.shelfError}>
          {item.status === "reading"
            ? "Reading…"
            : item.status === "error"
              ? item.error
              : `${formatBytes(item.file.size)} · ${(item.chars ?? 0).toLocaleString()} characters`}
        </span>
      </span>
      {item.status !== "error" && (
        <button
          type="button"
          onClick={onAddToShelf}
          disabled={item.shelf === "adding" || item.shelf === "added"}
          title={
            item.shelf === "added"
              ? "On the Shelf: it's processed in the background and becomes searchable"
              : item.shelf === "failed"
                ? `Couldn't add it: ${item.shelfError}. Click to try again.`
                : "Also add this file to the Shelf, so later questions can search it"
          }
          className={cn(
            "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors shrink-0",
            item.shelf === "added"
              ? "border-teal-500/50 text-teal-400"
              : item.shelf === "failed"
                ? "border-rust-500/50 text-rust-300 hover:bg-ink-700"
                : "border-ink-600 text-paper-400 hover:text-brass-300 hover:border-brass-400/60"
          )}
        >
          {item.shelf === "adding" ? (
            <Loader2 size={11} className="animate-spin" />
          ) : item.shelf === "added" ? (
            <Check size={11} />
          ) : (
            <Library size={11} />
          )}
          {item.shelf === "added" ? "On Shelf" : item.shelf === "adding" ? "Adding…" : "Add to Shelf"}
        </button>
      )}
      <button
        type="button"
        onClick={onRemove}
        className="p-1 rounded-full text-paper-400 hover:text-paper-200 hover:bg-ink-700 transition-colors shrink-0"
        aria-label={`Remove ${item.file.name}`}
      >
        <X size={13} />
      </button>
    </div>
  );
}

/** The files sent with a question, above it in the chat. */
export function SentFiles({ files }: { files: SentFile[] }) {
  return (
    <div className="flex flex-wrap justify-end gap-1.5 mb-1 max-w-[75%]">
      {files.map((f) => {
        const Icon = iconFor(f.name);
        return (
          <span
            key={f.name}
            className="flex items-center gap-1.5 rounded-lg border border-ink-600 bg-ink-800 px-2 py-1 text-[11px] text-paper-300 min-w-0"
            title={
              f.truncated
                ? `${f.name}: only the start was sent (${f.chars.toLocaleString()} characters is more than fits the model)`
                : f.name
            }
          >
            <Icon size={12} className="text-paper-400 shrink-0" />
            <span className="truncate max-w-[200px]">{f.name}</span>
            {f.truncated && <span className="text-brass-300 shrink-0">cut</span>}
            {f.documentId && (
              <a href={`/shelf/${f.documentId}`} className="text-teal-400 hover:underline shrink-0" title="Open it on the Shelf">
                Shelf
              </a>
            )}
          </span>
        );
      })}
    </div>
  );
}
