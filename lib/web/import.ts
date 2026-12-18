// "Add to shelf" for a web source: downloads a URL and adds it to the
// Shelf as a document, through the same ingest job an upload uses.
//
//  - PDFs, Word files and plain-text files (txt, md, csv) are extracted
//    exactly as if the user had uploaded them.
//  - Web pages become Markdown: the readable article text (lib/web/readable)
//    under a short header naming the page and where it came from, so
//    answers citing it can say so.
//
// Every request goes through the SSRF guard: the URL comes from a web
// search result or a model's tool call, not from the user typing it, so
// it must never be allowed to reach an internal address.

import { and, desc, eq, ne } from "drizzle-orm";
import { getDb, documentsTable } from "@/db";
import { guardedRequest } from "@/lib/agent/ssrf-guard";
import { extractText, isSupportedFile } from "@/lib/rag/extract-text";
import { pagesNeedingOcr } from "@/lib/rag/ocr";
import { enqueueJob } from "@/lib/jobs/queue";
import { describeError } from "@/lib/db-errors";
import { saveOriginalFile } from "@/lib/rag/document-files";
import { htmlToReadable, looksLikeHtml } from "./readable";

const MAX_DOWNLOAD_BYTES = (Number(process.env.MAX_UPLOAD_MB) || 25) * 1024 * 1024;
// A page with less readable text than this is almost certainly an app
// shell that needs JavaScript, a login wall, or a cookie interstitial.
const MIN_PAGE_CHARS = 200;

export class WebImportError extends Error {}

/** The same page under a different #fragment is the same page. */
export function normalizeSourceUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  return url.toString();
}

/** A file name for the Shelf: the page's title, else the URL's last path segment. */
export function documentNameFor(url: URL, title: string | null, ext: string): string {
  const fromTitle = title?.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
  const lastSegment = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "").replace(/\.[a-z0-9]+$/i, "");
  const base = (fromTitle || lastSegment || url.hostname).slice(0, 120).trim();
  return `${base}.${ext}`;
}

function extensionFor(contentType: string | null, url: URL): string | null {
  const type = contentType?.split(";")[0].trim().toLowerCase() ?? "";
  if (type === "application/pdf") return "pdf";
  if (type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "xlsx";
  if (type === "text/markdown") return "md";
  if (type === "text/csv") return "csv";
  if (type === "text/plain") {
    const fromPath = url.pathname.split(".").pop()?.toLowerCase();
    return fromPath === "md" || fromPath === "markdown" || fromPath === "csv" ? fromPath : "txt";
  }
  // Servers often send files as application/octet-stream: trust the path.
  const fromPath = url.pathname.split(".").pop()?.toLowerCase();
  if (fromPath && ["pdf", "docx", "xlsx", "txt", "md", "markdown", "csv"].includes(fromPath)) return fromPath;
  return null;
}

export type WebImportResult = {
  document: typeof documentsTable.$inferSelect;
  /** The URL was already on the Shelf: nothing new was added. */
  alreadyOnShelf: boolean;
};

export type WebImportOptions = {
  /** A title to name the document by, e.g. the search result's. */
  hintTitle?: string | null;
  /**
   * The URL is a PDF found behind a web result (lib/web/pdf-link.ts). If
   * it turns out not to be one (a login page, a viewer), the import fails
   * instead of quietly saving that page.
   */
  expectPdf?: boolean;
};

export async function importWebDocument(
  rawUrl: string,
  { hintTitle = null, expectPdf = false }: WebImportOptions = {}
): Promise<WebImportResult> {
  let sourceUrl: string;
  try {
    sourceUrl = normalizeSourceUrl(rawUrl.trim());
  } catch {
    throw new WebImportError("That isn't a valid URL.");
  }
  if (!/^https?:\/\//i.test(sourceUrl)) throw new WebImportError("Only http and https links can be added.");

  const db = getDb();
  const [existing] = await db
    .select()
    .from(documentsTable)
    .where(and(eq(documentsTable.sourceUrl, sourceUrl), ne(documentsTable.status, "failed")))
    .orderBy(desc(documentsTable.createdAt))
    .limit(1);
  if (existing) return { document: existing, alreadyOnShelf: true };

  let response;
  try {
    response = await guardedRequest(sourceUrl, {
      method: "GET",
      timeoutMs: 30_000,
      maxBytes: MAX_DOWNLOAD_BYTES,
      headers: {
        // Some sites refuse requests without a browser-like Accept header.
        Accept: "text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (compatible; ReadingRoom/1.0)",
      },
    });
  } catch (err: any) {
    throw new WebImportError(`Couldn't download the page: ${err?.message ?? "request failed"}`);
  }
  if (!response.ok) throw new WebImportError(`The site answered with status ${response.status}.`);

  const finalUrl = new URL(response.finalUrl);
  const isHtml = looksLikeHtml(response.contentType, response.body);
  const fileExt = isHtml ? null : extensionFor(response.contentType, finalUrl);

  if (expectPdf && fileExt !== "pdf") {
    throw new WebImportError(
      isHtml
        ? "The PDF link opened a web page instead of the PDF: the site may need a login, or only shows it in its own viewer."
        : "The PDF link didn't return a PDF."
    );
  }

  if (!isHtml && !fileExt) {
    throw new WebImportError(
      `This link is a ${response.contentType?.split(";")[0] ?? "file type"} the Shelf can't read. It takes web pages, PDF, DOCX, XLSX, and text and code files.`
    );
  }
  if (!isHtml && response.truncated) {
    throw new WebImportError(
      `The file is over the ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)}MB limit (MAX_UPLOAD_MB).`
    );
  }

  let name: string;
  let payload: { pages: string[] | null; text: string | null };
  let ocrFile: Buffer | undefined;

  if (isHtml) {
    const page = htmlToReadable(response.text);
    if (page.text.length < MIN_PAGE_CHARS) {
      throw new WebImportError(
        "This page has almost no readable text: it may need JavaScript, a login, or a cookie consent to show its content."
      );
    }
    const title = page.title ?? hintTitle ?? null;
    const header = [
      `# ${title ?? finalUrl.hostname}`,
      "",
      `Source: ${sourceUrl}`,
      page.siteName ? `Site: ${page.siteName}` : null,
      page.author ? `Author: ${page.author}` : null,
      page.publishedAt ? `Published: ${page.publishedAt}` : null,
      `Retrieved: ${new Date().toISOString().slice(0, 10)}`,
    ]
      .filter((line) => line !== null)
      .join("\n");
    name = documentNameFor(finalUrl, title, "md");
    payload = { pages: null, text: `${header}\n\n${page.text}` };
  } else {
    name = documentNameFor(finalUrl, hintTitle ?? null, fileExt!);
    const mime = response.contentType?.split(";")[0].trim() ?? "";
    if (!isSupportedFile(name, mime)) throw new WebImportError("The Shelf can't read this file type.");
    let extracted;
    try {
      extracted = await extractText(response.body, name, mime);
    } catch (err: any) {
      throw new WebImportError(`Couldn't read the file: ${err?.message ?? "extraction failed"}`);
    }
    const needsOcr = extracted.pages ? pagesNeedingOcr(extracted.pages).length > 0 : false;
    if (!extracted.text.trim() && !needsOcr) throw new WebImportError("No extractable text was found in this file.");
    payload = extracted.pages ? { pages: extracted.pages, text: null } : { pages: null, text: extracted.text };
    ocrFile = needsOcr ? response.body : undefined;
  }

  const [doc] = await db
    .insert(documentsTable)
    .values({
      name,
      fileType: name.split(".").pop()!.toLowerCase(),
      status: "queued",
      stage: "queued",
      sourceUrl,
    })
    .returning();

  // A downloaded file (PDF, DOCX...) is kept like an upload; a web page's
  // Markdown text already is the whole document.
  if (!isHtml) await saveOriginalFile(doc.id, name, response.body);

  try {
    await enqueueJob({ type: "ingest", documentId: doc.id, payload, file: ocrFile });
  } catch (err) {
    const [failed] = await db
      .update(documentsTable)
      .set({ status: "failed", stage: null, error: describeError(err, "Processing failed") })
      .where(eq(documentsTable.id, doc.id))
      .returning();
    return { document: failed, alreadyOnShelf: false };
  }
  return { document: doc, alreadyOnShelf: false };
}
