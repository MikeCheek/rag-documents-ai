import { getDb, documentFilesTable } from "@/db";

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** A trustworthy type for serving the file back: from its extension, not the browser's claim. */
export function mimeTypeFor(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/**
 * Keeps a document's original file for the Shelf's reader and download.
 * Best-effort: the document is fully usable without it (the reader falls
 * back to its text), so a failure here never fails the upload.
 */
export async function saveOriginalFile(documentId: string, fileName: string, data: Buffer): Promise<void> {
  try {
    await getDb()
      .insert(documentFilesTable)
      .values({ documentId, fileName, mimeType: mimeTypeFor(fileName), sizeBytes: data.length, data })
      .onConflictDoNothing();
  } catch (err) {
    console.error(`Couldn't keep the original file of ${fileName}:`, err);
  }
}
