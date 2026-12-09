import { eq } from "drizzle-orm";
import { getDb, documentFilesTable } from "@/db";
import { isUuid } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The original uploaded file. Shown inline (the reader embeds PDFs) unless
 * ?download=1. Served with a locked-down CSP and nosniff, so a file can
 * never run as a page of this app, whatever it contains.
 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) return new Response("Not found", { status: 404 });
  const db = getDb();
  const [file] = await db.select().from(documentFilesTable).where(eq(documentFilesTable.documentId, params.id));
  if (!file) return new Response("This document's original file wasn't kept.", { status: 404 });

  const download = new URL(req.url).searchParams.get("download") === "1";
  // RFC 5987 encoding, so names with accents or quotes survive.
  const asciiName = file.fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const disposition = `${download ? "attachment" : "inline"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`;

  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.mimeType.startsWith("text/") ? `${file.mimeType}; charset=utf-8` : file.mimeType,
      "Content-Length": String(file.data.length),
      "Content-Disposition": disposition,
      "X-Content-Type-Options": "nosniff",
      // Chrome refuses to render a PDF under a `sandbox` CSP, and its PDF
      // viewer is isolated anyway; everything else gets the sandbox.
      ...(file.mimeType === "application/pdf"
        ? {}
        : { "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }),
      "Cache-Control": "private, max-age=3600",
    },
  });
}
