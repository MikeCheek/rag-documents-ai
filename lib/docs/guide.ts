// The app's own guide on the Shelf: README.md and docs/guide/*.md become
// documents named "Reading Room guide: …", so the chat can answer questions
// about how the app works. Synced when the worker starts:
//
//  - a guide file not seen before is added and indexed like an upload;
//  - one whose text changed (the app was updated) is indexed again in
//    place, under the same document;
//  - one whose document is missing is added again: the guide can't be
//    deleted from the Shelf (the API refuses), so this only follows a
//    restore or a change made directly in the database;
//  - one no longer shipped with the app is removed.
//
// APP_GUIDE_ON_SHELF=0 turns it off. Screenshots and links to other files
// mean nothing on the Shelf, so images are dropped and relative links keep
// only their text.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { eq, isNotNull } from "drizzle-orm";
import { getDb, documentsTable, guideDocumentsTable } from "@/db";
import { enqueueJob } from "@/lib/jobs/queue";

export const GUIDE_NAME_PREFIX = "Reading Room guide: ";

export type GuideFile = { key: string; title: string; text: string };

/** The guide's text as it's indexed: no images, relative links as plain text. */
export function cleanGuideText(markdown: string): string {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^[ \t]*!\[[^\]]*\]\([^)]*\)[ \t]*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\((?!https?:|mailto:)[^)]*\)/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The first "# " heading, or the file name without its number and extension. */
export function guideTitle(markdown: string, fileName: string): string {
  const heading = markdown.match(/^#\s+(.+?)\s*$/m)?.[1];
  if (heading) return heading.replace(/[*_`]/g, "");
  const base = fileName.replace(/\.md$/i, "").replace(/^\d+[-_ ]*/, "").replace(/[-_]+/g, " ");
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** README.md (as the overview) and docs/guide/*.md, in file-name order. */
export async function readGuideFiles(root: string): Promise<GuideFile[]> {
  const files: GuideFile[] = [];
  const readme = await readFile(path.join(root, "README.md"), "utf8").catch(() => null);
  if (readme) files.push({ key: "README.md", title: "Overview", text: cleanGuideText(readme) });

  const dir = path.join(root, "docs", "guide");
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.toLowerCase().endsWith(".md")).sort();
  for (const name of names) {
    const markdown = await readFile(path.join(dir, name), "utf8");
    files.push({ key: `docs/guide/${name}`, title: guideTitle(markdown, name), text: cleanGuideText(markdown) });
  }
  return files.filter((f) => f.text.length > 0);
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** Adds, updates and removes the guide's documents to match the files shipped with the app. */
export async function syncGuideDocuments(root = process.cwd()): Promise<void> {
  if (process.env.APP_GUIDE_ON_SHELF === "0") return;
  const files = await readGuideFiles(root);
  // Not shipped here (e.g. a deployment without docs/): leave things as they are.
  if (files.length === 0) return;

  const db = getDb();
  const rows = await db.select().from(guideDocumentsTable);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  let added = 0;
  let updated = 0;

  for (const file of files) {
    const hash = hashOf(file.text);
    const row = byKey.get(file.key);
    const name = `${GUIDE_NAME_PREFIX}${file.title}.md`;
    if (row && row.documentId !== null && row.contentHash === hash) continue; // current

    if (!row || row.documentId === null) {
      const [doc] = await db
        .insert(documentsTable)
        .values({ name, fileType: "md", status: "queued", stage: "queued" })
        .returning({ id: documentsTable.id });
      await enqueueJob({ type: "ingest", documentId: doc.id, payload: { pages: null, text: file.text } });
      await db
        .insert(guideDocumentsTable)
        .values({ key: file.key, contentHash: hash, documentId: doc.id })
        .onConflictDoUpdate({
          target: guideDocumentsTable.key,
          set: { contentHash: hash, documentId: doc.id, updatedAt: new Date() },
        });
      added++;
    } else {
      // Indexed again in place (the new passages replace the old ones in one
      // transaction), and the summary is written afresh.
      await db
        .update(documentsTable)
        .set({ name, summary: null, summaryTopics: null, summaryAttemptedAt: null })
        .where(eq(documentsTable.id, row.documentId!));
      await enqueueJob({ type: "ingest", documentId: row.documentId!, payload: { pages: null, text: file.text } });
      await db
        .update(guideDocumentsTable)
        .set({ contentHash: hash, updatedAt: new Date() })
        .where(eq(guideDocumentsTable.key, file.key));
      updated++;
    }
  }

  // Guide files the app no longer ships.
  const shipped = new Set(files.map((f) => f.key));
  let removed = 0;
  for (const row of rows) {
    if (shipped.has(row.key)) continue;
    if (row.documentId) await db.delete(documentsTable).where(eq(documentsTable.id, row.documentId));
    await db.delete(guideDocumentsTable).where(eq(guideDocumentsTable.key, row.key));
    removed++;
  }

  if (added || updated || removed) {
    console.log(`App guide on the Shelf: ${added} added, ${updated} updated, ${removed} removed.`);
  }
}

/** Ids of the guide's documents (to leave them out of Today's extract and exports). */
export async function guideDocumentIds(): Promise<Set<string>> {
  const rows = await getDb()
    .select({ id: guideDocumentsTable.documentId })
    .from(guideDocumentsTable)
    .where(isNotNull(guideDocumentsTable.documentId));
  return new Set(rows.map((r) => r.id!));
}
