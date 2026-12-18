// Files attached to a chat question (other than images, which a vision
// model describes: lib/rag/vision.ts). Their text is read once, when they
// are attached (app/api/attachments/route.ts), sent with the question,
// and saved on it, so follow-up questions still have it.

import { fileExtension } from "./extract-text";

/** A file attached to a question, as the model gets it and the chat stores it. */
export type ChatFile = {
  name: string;
  mimeType: string;
  /** The text the model gets: the file's, cut to fit when needed. */
  text: string;
  /** Characters in the whole file, before any cut. */
  chars: number;
  truncated: boolean;
  /** Set when the file was also added to the Shelf. */
  documentId?: string | null;
};

export const MAX_CHAT_FILES = 5;

/**
 * Characters of attached text one question can carry: about a third of the
 * model's window (3.5 characters a token), so the conversation, passages
 * and the answer still fit. 12,800 tokens (the local model) gives about
 * 15,000 characters; never more than 120,000.
 */
export function attachmentBudgetChars(windowTokens: number): number {
  return Math.max(4_000, Math.min(120_000, Math.floor(windowTokens * 3.5 * 0.33)));
}

/**
 * The files sent with a question, checked and cut to `budget` characters
 * in all. A small file keeps all of its text; what's left is shared
 * equally by the larger ones. A string is an error to show.
 */
export function parseChatFiles(raw: unknown, budget: number): ChatFile[] | string {
  if (raw == null) return [];
  if (!Array.isArray(raw)) return "Attached files must be a list.";
  if (raw.length > MAX_CHAT_FILES) return `Attach at most ${MAX_CHAT_FILES} files to one question.`;
  const files: Omit<ChatFile, "truncated">[] = [];
  for (const item of raw) {
    const r = (item ?? {}) as Record<string, unknown>;
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 200) : "file";
    if (typeof r.text !== "string") return `"${name}" has no text.`;
    const text = r.text.replace(/\u0000/g, "");
    if (!text.trim()) return `"${name}" has no text the model could read.`;
    files.push({
      name,
      mimeType: typeof r.mimeType === "string" ? r.mimeType.slice(0, 100) : "",
      text,
      chars: text.length,
      documentId: typeof r.documentId === "string" && /^[0-9a-f-]{36}$/i.test(r.documentId) ? r.documentId : null,
    });
  }
  // Fair shares: the smallest files first, each taking what it needs up to
  // an equal share of what's still left.
  const order = files.map((f, i) => i).sort((a, b) => files[a].chars - files[b].chars);
  const allowed = new Array<number>(files.length);
  let left = budget;
  order.forEach((index, n) => {
    const share = Math.floor(left / (files.length - n));
    allowed[index] = Math.min(files[index].chars, share);
    left -= allowed[index];
  });
  return files.map((f, i) => ({
    ...f,
    text: f.chars > allowed[i] ? f.text.slice(0, allowed[i]) : f.text,
    truncated: f.chars > allowed[i],
  }));
}

const FENCE_LANGUAGE: Record<string, string> = {
  py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "tsx", jsx: "jsx",
  sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", yml: "yaml", md: "markdown", rs: "rust", rb: "ruby",
  kt: "kotlin", cs: "csharp", hpp: "cpp", cc: "cpp", h: "c",
};

/**
 * A question with its attached files' text after it, as the models get it.
 * The chat shows and stores the question alone.
 */
export function withFiles(text: string, files: Pick<ChatFile, "name" | "text" | "chars" | "truncated">[] | null | undefined): string {
  if (!files?.length) return text;
  const blocks = files.map((f) => {
    const ext = fileExtension(f.name);
    const lang = FENCE_LANGUAGE[ext] ?? (ext && ext.length <= 10 ? ext : "");
    const note = f.truncated
      ? ` (the first ${f.text.length.toLocaleString("en")} of ${f.chars.toLocaleString("en")} characters: the rest didn't fit)`
      : "";
    // A fence longer than any backtick run inside, so the file can't close it.
    const longest = Math.max(2, ...(f.text.match(/`+/g) ?? []).map((s) => s.length));
    const fence = "`".repeat(longest + 1);
    return `[Attached file "${f.name}"${note}]\n${fence}${lang}\n${f.text}\n${fence}`;
  });
  return `${text}\n\n${blocks.join("\n\n")}`;
}
