// Files attached to a chat question (other than images, which a vision
// model describes: lib/rag/vision.ts). Their text is read once, when they
// are attached (app/api/attachments/route.ts), sent with the question,
// and saved on it, so follow-up questions still have it.

import { and, asc, cosineDistance, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { fileExtension } from "./extract-text";

/** A file attached to a question, as the model gets it and the chat stores it. */
export type ChatFile = {
  /** The stored file (chat_attachments), when it was attached through the app. */
  id?: string | null;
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

/** A stored file's details for the browser: everything but its text. */
export function publicFiles(files: ChatFile[] | null | undefined) {
  return files?.map(({ text: _text, ...file }) => file) ?? null;
}

// ---------------------------------------------------------------------------
// Stored attachments: the file is kept when it's attached, so the Python
// sandbox gets the real file and a long one can be searched, not just cut.
// ---------------------------------------------------------------------------

/** Unsent attachments are deleted after this long. */
const UNSENT_TTL_MS = 24 * 60 * 60 * 1000;

/** Saves an attached file; returns its id. Also clears old unsent ones. */
export async function storeAttachment(file: { name: string; mimeType: string; data: Buffer; text: string }): Promise<string> {
  const { getDb, chatAttachmentsTable } = await import("@/db");
  const db = getDb();
  await db
    .delete(chatAttachmentsTable)
    .where(and(isNull(chatAttachmentsTable.chatId), lt(chatAttachmentsTable.createdAt, new Date(Date.now() - UNSENT_TTL_MS))))
    .catch(() => {});
  const [row] = await db
    .insert(chatAttachmentsTable)
    .values({
      name: file.name.slice(0, 200),
      mimeType: file.mimeType.slice(0, 100),
      sizeBytes: file.data.length,
      data: file.data,
      text: file.text,
      chars: file.text.length,
    })
    .returning({ id: chatAttachmentsTable.id });
  return row.id;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The files sent with a question: stored ones by id (not yet sent, or from
 * this chat), or, from the automation API, as { name, text }. Each keeps
 * its whole text here; fitFiles cuts them to the window. A string is an
 * error to show.
 */
export async function loadChatFiles(raw: unknown, chatId: string | null): Promise<ChatFile[] | string> {
  if (raw == null) return [];
  if (!Array.isArray(raw)) return "Attached files must be a list.";
  if (raw.length > MAX_CHAT_FILES) return `Attach at most ${MAX_CHAT_FILES} files to one question.`;
  const ids = raw.map((r) => (r as { id?: unknown })?.id).filter((id): id is string => typeof id === "string" && UUID.test(id));
  let stored = new Map<string, { id: string; name: string; mimeType: string; text: string; chars: number }>();
  if (ids.length) {
    const { getDb, chatAttachmentsTable } = await import("@/db");
    const rows = await getDb()
      .select({ id: chatAttachmentsTable.id, name: chatAttachmentsTable.name, mimeType: chatAttachmentsTable.mimeType,
        text: chatAttachmentsTable.text, chars: chatAttachmentsTable.chars })
      .from(chatAttachmentsTable)
      .where(and(
        inArray(chatAttachmentsTable.id, ids),
        chatId ? or(isNull(chatAttachmentsTable.chatId), eq(chatAttachmentsTable.chatId, chatId)) : isNull(chatAttachmentsTable.chatId)
      ));
    stored = new Map(rows.map((r) => [r.id, r]));
  }
  const files: ChatFile[] = [];
  for (const item of raw) {
    const r = (item ?? {}) as Record<string, unknown>;
    const documentId = typeof r.documentId === "string" && UUID.test(r.documentId) ? r.documentId : null;
    if (typeof r.id === "string") {
      const row = stored.get(r.id);
      if (!row) return "An attached file has expired or belongs to another chat. Attach it again.";
      files.push({ id: row.id, name: row.name, mimeType: row.mimeType, text: row.text, chars: row.chars, truncated: false, documentId });
      continue;
    }
    const parsed = parseChatFiles([r], Number.MAX_SAFE_INTEGER);
    if (typeof parsed === "string") return parsed;
    files.push({ ...parsed[0], documentId });
  }
  return files;
}

/** Links a question's stored files to its chat, so they last as long as the chat. */
export async function linkAttachments(files: ChatFile[], chatId: string): Promise<void> {
  const ids = files.map((f) => f.id).filter((id): id is string => !!id);
  if (!ids.length) return;
  const { getDb, chatAttachmentsTable } = await import("@/db");
  await getDb()
    .update(chatAttachmentsTable)
    .set({ chatId })
    .where(and(inArray(chatAttachmentsTable.id, ids), isNull(chatAttachmentsTable.chatId)));
}

/**
 * Cuts the files to `budget` characters in all, like parseChatFiles. A
 * stored file that doesn't fit whole gets its start (40% of its share)
 * and then the passages most related to the question, in reading order,
 * so a long report still answers a question about its middle.
 */
export async function fitFiles(files: ChatFile[], budget: number, question: string): Promise<ChatFile[]> {
  const cut = parseChatFiles(files.map((f) => ({ name: f.name, mimeType: f.mimeType, text: f.text })), budget);
  if (typeof cut === "string") return files;
  return Promise.all(
    files.map(async (f, i) => {
      const allowed = cut[i].text.length;
      if (!cut[i].truncated) return { ...f, truncated: false };
      if (!f.id || !question.trim()) return { ...f, text: cut[i].text, truncated: true };
      try {
        return { ...f, text: await excerpt(f.id, f.text, allowed, question), truncated: true };
      } catch (err) {
        console.error("Attachment excerpt failed:", err);
        return { ...f, text: cut[i].text, truncated: true };
      }
    })
  );
}

async function excerpt(id: string, text: string, allowed: number, question: string): Promise<string> {
  const headChars = Math.floor(allowed * 0.4);
  const head = text.slice(0, headChars);
  let left = allowed - head.length;
  const hits = (await searchAttachmentChunks([id], question, 12)).filter((h) => h.start >= headChars);
  const picked: { start: number; content: string }[] = [];
  for (const hit of hits) {
    const marker = `\n[… from character ${hit.start.toLocaleString("en")} …]\n`;
    if (hit.content.length + marker.length > left) continue;
    picked.push(hit);
    left -= hit.content.length + marker.length;
  }
  picked.sort((a, b) => a.start - b.start);
  return head + picked.map((p) => `\n[… from character ${p.start.toLocaleString("en")} …]\n${p.content}`).join("");
}

/** Splits and embeds a stored file once, the first time it's searched. */
async function ensureChunks(ids: string[]): Promise<void> {
  const { getDb, chatAttachmentsTable, chatAttachmentChunksTable } = await import("@/db");
  const db = getDb();
  const done = await db
    .selectDistinct({ id: chatAttachmentChunksTable.attachmentId })
    .from(chatAttachmentChunksTable)
    .where(inArray(chatAttachmentChunksTable.attachmentId, ids));
  const missing = ids.filter((id) => !done.some((d) => d.id === id));
  if (!missing.length) return;
  const { chunkText } = await import("./chunk");
  const { generateEmbeddings } = await import("./embeddings");
  const rows = await db
    .select({ id: chatAttachmentsTable.id, text: chatAttachmentsTable.text })
    .from(chatAttachmentsTable)
    .where(inArray(chatAttachmentsTable.id, missing));
  for (const row of rows) {
    const chunks = chunkText(row.text);
    // Where each passage starts in the text, for "from character N".
    let from = 0;
    const starts = chunks.map((c) => {
      const at = row.text.indexOf(c.slice(0, 60), Math.max(0, from - 2_000));
      if (at >= 0) from = at + 1;
      return Math.max(0, at);
    });
    for (let i = 0; i < chunks.length; i += 32) {
      const batch = chunks.slice(i, i + 32);
      const vectors = await generateEmbeddings(batch, "passage");
      await db
        .insert(chatAttachmentChunksTable)
        .values(batch.map((content, j) => ({ attachmentId: row.id, chunkIndex: i + j, start: starts[i + j], content, embedding: vectors[j] })))
        .onConflictDoNothing();
    }
  }
}

/** The passages of stored files most related to `query`, best first. */
export async function searchAttachmentChunks(
  ids: string[],
  query: string,
  limit = 5
): Promise<{ attachmentId: string; name: string; start: number; content: string; similarity: number }[]> {
  if (!ids.length) return [];
  await ensureChunks(ids);
  const { getDb, chatAttachmentsTable, chatAttachmentChunksTable } = await import("@/db");
  const { generateEmbedding } = await import("./embeddings");
  const vector = await generateEmbedding(query);
  const distance = cosineDistance(chatAttachmentChunksTable.embedding, vector);
  return getDb()
    .select({
      attachmentId: chatAttachmentChunksTable.attachmentId,
      name: chatAttachmentsTable.name,
      start: chatAttachmentChunksTable.start,
      content: chatAttachmentChunksTable.content,
      similarity: sql<number>`1 - (${distance})`,
    })
    .from(chatAttachmentChunksTable)
    .innerJoin(chatAttachmentsTable, eq(chatAttachmentsTable.id, chatAttachmentChunksTable.attachmentId))
    .where(inArray(chatAttachmentChunksTable.attachmentId, ids))
    .orderBy(distance)
    .limit(limit);
}

/** The files attached anywhere in a chat, for the agent's tools. */
export async function chatAttachmentList(chatId: string): Promise<{ id: string; name: string; chars: number; sizeBytes: number }[]> {
  const { getDb, chatAttachmentsTable } = await import("@/db");
  return getDb()
    .select({ id: chatAttachmentsTable.id, name: chatAttachmentsTable.name, chars: chatAttachmentsTable.chars, sizeBytes: chatAttachmentsTable.sizeBytes })
    .from(chatAttachmentsTable)
    .where(eq(chatAttachmentsTable.chatId, chatId))
    .orderBy(asc(chatAttachmentsTable.createdAt));
}

/** A stored file's bytes, for the Python sandbox. */
export async function attachmentData(id: string): Promise<{ name: string; data: Buffer } | null> {
  const { getDb, chatAttachmentsTable } = await import("@/db");
  const [row] = await getDb()
    .select({ name: chatAttachmentsTable.name, data: chatAttachmentsTable.data })
    .from(chatAttachmentsTable)
    .where(eq(chatAttachmentsTable.id, id));
  return row ? { name: row.name, data: Buffer.from(row.data) } : null;
}
